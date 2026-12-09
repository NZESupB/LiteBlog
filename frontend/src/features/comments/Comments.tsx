import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Pencil, Reply, Smile, Trash2, X } from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { api, json } from '../../lib/api'
import { errorMessage, parseTime, type Comment, type Post } from '../../lib/types'
import { Avatar } from '../../components/Avatar'
import { attachInlineInputViewport } from '../../native/composer-viewport.js'
import { attachEmojiButton, closeEmojiPanel } from '../../native/ui/emoji-picker.js'

// 长文编辑框最多 6 行左右（含内边距约 160px），超出后改为框内纵向滚动。
const MAX_INPUT_HEIGHT = 160
// 与 IME 组合态下的 keyCode 保持一致的兜底值。
const IME_PROCESS_KEY = 229

// 随内容自动增高：先归零再按 scrollHeight 取高，最后夹到上限；长度经浏览器真实折行计算。
function fitTextarea(node: HTMLTextAreaElement | null) {
  if (!node) return
  node.style.height = 'auto'
  const border = Math.max(0, node.offsetHeight - node.clientHeight)
  node.style.height = `${Math.min(node.scrollHeight + border, MAX_INPUT_HEIGHT)}px`
}

function formatCommentTime(createdAt: string): string {
  const time = parseTime(createdAt).getTime()
  const diffSec = Math.floor((Date.now() - time) / 1000)
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  const date = parseTime(createdAt)
  const today = new Date()
  const isToday =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const timeStr = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (isToday) return `今天 ${timeStr}`
  return `${date.getMonth() + 1}月${date.getDate()}日 ${timeStr}`
}

function highlightComment(targetId: number) {
  const element = document.getElementById(`comment-${targetId}`)
  if (element) {
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element.classList.remove('comment-target-flash')
    void element.offsetWidth
    element.classList.add('comment-target-flash')
    setTimeout(() => {
      element.classList.remove('comment-target-flash')
    }, 1500)
  }
}

// 统一处理发表/回复/编辑框的键盘语义：Enter 换行，Ctrl/Cmd+Enter 提交，Escape 取消。
function composerKeyDown(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  actions: { submit: () => void; cancel: () => void },
  composing: boolean,
) {
  const native = event.nativeEvent
  if (composing || native.isComposing || native.keyCode === IME_PROCESS_KEY) return
  if (event.key === 'Escape') {
    event.preventDefault()
    actions.cancel()
    return
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    actions.submit()
  }
}

// 就地编辑：预填当前内容、展开即按内容适配高度并聚焦。
function CommentEditor({
  comment,
  busy,
  onSave,
  onCancel,
}: {
  comment: Comment
  busy: boolean
  onSave: (content: string) => void
  onCancel: () => void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const emoji = useRef<HTMLButtonElement>(null)
  const composing = useRef(false)
  useLayoutEffect(() => {
    const node = input.current
    if (!node) return
    fitTextarea(node)
    node.focus({ preventScroll: true })
    node.setSelectionRange(node.value.length, node.value.length)
    const start = () => {
      composing.current = true
    }
    const end = () => {
      composing.current = false
    }
    node.addEventListener('compositionstart', start)
    node.addEventListener('compositionend', end)
    return () => {
      node.removeEventListener('compositionstart', start)
      node.removeEventListener('compositionend', end)
      composing.current = false
    }
  }, [comment.id])
  useEffect(() => {
    if (!emoji.current || !input.current) return
    const detach = attachEmojiButton(emoji.current, input.current)
    return () => {
      if (typeof detach === 'function') detach()
      closeEmojiPanel(true)
    }
  }, [comment.id])
  const submit = () => {
    if (busy || !input.current) return
    onSave(input.current.value)
  }
  return (
    <form
      className="comment-form comment-edit-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <textarea
        ref={input}
        className="comment-input"
        aria-label="编辑评论内容"
        defaultValue={comment.content}
        placeholder="修改这条评论…"
        maxLength={500}
        onInput={(event) => fitTextarea(event.currentTarget)}
        onKeyDown={(event) => composerKeyDown(event, { submit, cancel: onCancel }, composing.current)}
      />
      <div className="comment-form-foot">
        <button ref={emoji} type="button" className="emoji-btn" aria-label="选择表情">
          <Smile className="icon" />
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          取消
        </button>
        <button className="btn" disabled={busy}>
          保存
        </button>
      </div>
    </form>
  )
}

export function Comments({
  post,
  composing,
  focusRequest = 0,
  onClose,
}: {
  post: Post
  composing: boolean
  focusRequest?: number
  onClose?: () => void
}) {
  const { site } = useApp()
  const [comments, setComments] = useState<Comment[]>([])
  const [reply, setReply] = useState<Comment | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [replyOpen, setReplyOpen] = useState(false)
  const showForm = composing || replyOpen
  const form = useRef<HTMLFormElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    emoji = useRef<HTMLButtonElement>(null)
  const composingRef = useRef(false)
  const edits = useRef(0)
  const submission = useRef<AbortController | null>(null)
  const [focusVersion, setFocusVersion] = useState(0)
  const userId = site.user?.id
  const closeForm = useCallback(() => {
    setReply(null)
    setReplyOpen(false)
    onClose?.()
    closeEmojiPanel(true)
  }, [onClose])
  useEffect(() => {
    return () => {
      submission.current?.abort()
    }
  }, [post.id])
  const [revision, setRevision] = useState(0)
  const location = useLocation()
  useEffect(() => {
    const controller = new AbortController()
    api<{ comments: Comment[] }>(`/api/posts/${post.id}/comments`, { signal: controller.signal })
      .then(({ comments }) => {
        if (!controller.signal.aborted) {
          setComments(comments)
          setError('')
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(errorMessage(error))
      })
    return () => controller.abort()
  }, [post.id, revision])
  useEffect(() => {
    if (!showForm || !site.user || !form.current || !input.current || !emoji.current) return
    const cleanup = attachInlineInputViewport(form.current, input.current)
    const detach = attachEmojiButton(emoji.current, input.current)
    const node = input.current
    const start = () => {
      composingRef.current = true
    }
    const end = () => {
      composingRef.current = false
    }
    node.addEventListener('compositionstart', start)
    node.addEventListener('compositionend', end)
    return () => {
      cleanup()
      if (typeof detach === 'function') detach()
      node.removeEventListener('compositionstart', start)
      node.removeEventListener('compositionend', end)
      composingRef.current = false
      closeEmojiPanel(true)
    }
  }, [site.user, showForm])
  useEffect(() => {
    if (showForm && userId) input.current?.focus({ preventScroll: true })
  }, [showForm, focusVersion, focusRequest, userId])
  useEffect(() => {
    if (!showForm) return
    const onOutside = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (form.current?.contains(target)) return
      if (
        target instanceof Element &&
        (target.closest('.emoji-panel') ||
          target.closest('.comment-action-btn') ||
          target.closest('.comment-edit-form'))
      )
        return
      if (!input.current?.value.trim()) {
        closeForm()
      }
    }
    // Escape 交由输入框自身的键盘处理：表情面板打开时先被面板的捕获监听拦下。
    const timer = setTimeout(() => {
      document.addEventListener('click', onOutside)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('click', onOutside)
    }
  }, [showForm, closeForm])
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('comment')
    if (!id) return
    const element = document.getElementById(`comment-${id}`)
    if (element) {
      element.scrollIntoView({ block: 'center' })
      element.focus({ preventScroll: true })
    }
  }, [comments, location.search])
  const startEditing = (comment: Comment) => {
    setError('')
    setEditingId(comment.id)
  }
  const cancelEditing = useCallback(() => {
    closeEmojiPanel(true)
    setEditingId(null)
    setError('')
  }, [])
  const saveEditing = async (comment: Comment, content: string) => {
    // 请求进行中再做任何提交都视为重复提交，直接忽略。
    if (saving) return
    if (!content.trim()) {
      setError('评论不能为空')
      return
    }
    setSaving(true)
    setError('')
    try {
      await json(`/api/posts/${post.id}/comments/${comment.id}`, 'PUT', { content })
      setEditingId(null)
      // 重新读取列表：父评论被编辑后，子回复的引用内容也要跟着更新。
      setRevision((n) => n + 1)
    } catch (cause) {
      // 失败时保留编辑态与草稿，让用户直接重试。
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="comments" aria-label="评论">
      <div className="comment-list">
        {comments.map((comment) => {
          const safeCommentDate = (() => {
            try {
              const d = parseTime(comment.created_at)
              return isNaN(d.getTime()) ? null : d
            } catch {
              return null
            }
          })()
          const safeUpdatedDate = (() => {
            if (!comment.updated_at) return null
            try {
              const d = parseTime(comment.updated_at)
              return isNaN(d.getTime()) ? null : d
            } catch {
              return null
            }
          })()
          const createdLabel = safeCommentDate ? safeCommentDate.toLocaleString('zh-CN') : comment.created_at
          const updatedLabel = safeUpdatedDate ? safeUpdatedDate.toLocaleString('zh-CN') : ''
          const editing = editingId === comment.id
          return (
            <div className="comment" key={comment.id} id={`comment-${comment.id}`} tabIndex={-1}>
              <Avatar name={comment.author} url={comment.avatarUrl} className="comment-avatar" />
              <div className="comment-body">
                <div className="comment-header">
                  <div className="comment-meta">
                    <strong className="comment-author-name">{comment.author}</strong>
                    {comment.reply_author && (
                      <span className="comment-reply-meta">
                        回复 <b>@{comment.reply_author}</b>
                      </span>
                    )}
                  </div>
                  <time
                    className="comment-time"
                    dateTime={safeCommentDate ? safeCommentDate.toISOString() : undefined}
                    title={updatedLabel ? `发布于 ${createdLabel} · 编辑于 ${updatedLabel}` : createdLabel}
                  >
                    {formatCommentTime(comment.created_at)}
                    {updatedLabel ? ' · 已编辑' : ''}
                  </time>
                </div>
                {editing ? (
                  <CommentEditor
                    key={`edit-${comment.id}`}
                    comment={comment}
                    busy={saving}
                    onSave={(content) => void saveEditing(comment, content)}
                    onCancel={cancelEditing}
                  />
                ) : (
                  <>
                    {comment.reply_content && (
                      <button
                        type="button"
                        className="comment-reply-quote"
                        onClick={() => comment.reply_to && highlightComment(comment.reply_to)}
                        title="点击跳转到原评论"
                      >
                        {comment.reply_content}
                      </button>
                    )}
                    <p className="comment-text">{comment.content}</p>
                    <div className="comment-actions">
                      {site.user && (
                        <button
                          type="button"
                          className="comment-action-btn"
                          onClick={() => {
                            ++edits.current
                            setReplyOpen(true)
                            setReply(comment)
                            setFocusVersion((value) => value + 1)
                          }}
                        >
                          <Reply className="icon" size={12} />
                          <span>回复</span>
                        </button>
                      )}
                      {/* 入口只取决于服务端返回的 canEdit，客户端时钟偏移不影响权限。 */}
                      {comment.canEdit === true && (
                        <button
                          type="button"
                          className="comment-action-btn"
                          onClick={() => startEditing(comment)}
                        >
                          <Pencil className="icon" size={12} />
                          <span>编辑</span>
                        </button>
                      )}
                      {site.user &&
                        (comment.user_id === site.user.id || post.user_id === site.user.id) &&
                        Date.now() - parseTime(comment.created_at).getTime() <= 86400000 && (
                          <button
                            type="button"
                            className="comment-action-btn delete"
                            onClick={async () => {
                              if (!confirm('确定删除这条评论吗？')) return
                              try {
                                await api(`/api/posts/${post.id}/comments/${comment.id}`, {
                                  method: 'DELETE',
                                })
                                setRevision((n) => n + 1)
                              } catch (error) {
                                setError(errorMessage(error))
                              }
                            }}
                          >
                            <Trash2 className="icon" size={12} />
                            <span>删除</span>
                          </button>
                        )}
                    </div>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {site.user && showForm && (
        <form
          className="comment-form"
          ref={form}
          onSubmit={async (event) => {
            event.preventDefault()
            const node = input.current
            if (busy || !node?.value.trim()) return
            submission.current?.abort()
            const controller = new AbortController()
            submission.current = controller
            const content = node.value
            const version = edits.current
            const replyToId = reply?.id
            setBusy(true)
            setError('')
            try {
              await json(
                `/api/posts/${post.id}/comments`,
                'POST',
                {
                  content: content.trim(),
                  replyToId,
                },
                controller.signal,
              )
              if (controller.signal.aborted) return
              if (edits.current === version && input.current === node && node.value === content) {
                node.value = ''
                closeForm()
              }
              setRevision((n) => n + 1)
            } catch (error) {
              if (!controller.signal.aborted) setError(errorMessage(error))
            } finally {
              if (!controller.signal.aborted) setBusy(false)
            }
          }}
        >
          <div className="comment-form-head">
            <span>{reply ? `回复 ${reply.author}` : '发表评论'}</span>
            <button type="button" className="comment-form-close" aria-label="收起评论框" onClick={closeForm}>
              <X className="icon" />
              <span>收起</span>
            </button>
          </div>
          <textarea
            ref={input}
            className="comment-input"
            aria-label="评论内容"
            placeholder={reply ? '写下回复…' : '写下评论…'}
            maxLength={500}
            onInput={(event) => {
              ++edits.current
              fitTextarea(event.currentTarget)
            }}
            onKeyDown={(event) =>
              composerKeyDown(
                event,
                {
                  submit: () => form.current?.requestSubmit(),
                  cancel: closeForm,
                },
                composingRef.current,
              )
            }
          />
          <div className="comment-form-foot">
            <button ref={emoji} type="button" className="emoji-btn" aria-label="选择表情">
              <Smile className="icon" />
            </button>
            <button className="btn" disabled={busy}>
              发送
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
