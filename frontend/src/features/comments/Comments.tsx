import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ChevronDown, ChevronUp, Pencil, Reply, Smile, Trash2, X } from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { api, json } from '../../lib/api'
import { errorMessage, parseTime, type Comment, type Post } from '../../lib/types'
import { Avatar } from '../../components/Avatar'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { attachInlineInputViewport } from '../../native/composer-viewport.js'
import { attachEmojiButton, closeEmojiPanel } from '../../native/ui/emoji-picker.js'
import {
  animateCollapse,
  disposeAnimations,
  motionTiming,
  prefersReducedMotion,
  resetCollapse,
} from '../../native/ui/motion.js'
import { claimCommentsEditing, registerCommentsEditor } from './editing-scope.js'
import { enqueueCommentWrite } from './write-queue.js'

// 长文编辑框最多 6 行左右（含内边距约 160px），超出后改为框内纵向滚动。
const MAX_INPUT_HEIGHT = 160
// 与 IME 组合态下的 keyCode 保持一致的兜底值。
const IME_PROCESS_KEY = 229

// 一次就地编辑会话：token 让迟到的保存结果只作用于发起它的那一次编辑。
type EditSession = { id: number; token: number }

// 随内容自动增高：先归零再按 scrollHeight 取高，最后夹到上限；长度经浏览器真实折行计算。
function fitTextarea(node: HTMLTextAreaElement | null) {
  if (!node) return
  node.style.height = 'auto'
  const border = Math.max(0, node.offsetHeight - node.clientHeight)
  node.style.height = `${Math.min(node.scrollHeight + border, MAX_INPUT_HEIGHT)}px`
}

// 可用宽度变化（旋转手机、改窗口宽度）会重新折行，旧的像素高度必须重算。
// 只比较宽度：写入高度也会触发观察回调，比较宽度才不会自反馈成死循环。
function observeInputWidth(node: HTMLTextAreaElement, refit: () => void) {
  let width = node.clientWidth
  const check = () => {
    if (!node.isConnected || !node.clientWidth) return
    if (Math.abs(node.clientWidth - width) < 1) return
    width = node.clientWidth
    refit()
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null
  observer?.observe(node)
  window.addEventListener('resize', check)
  return () => {
    observer?.disconnect()
    window.removeEventListener('resize', check)
  }
}

function isComposingKey(event: { nativeEvent: KeyboardEvent }, composing: boolean) {
  const native = event.nativeEvent
  return composing || native.isComposing || native.keyCode === IME_PROCESS_KEY
}

// Escape 由整个表单处理：表情面板收起后焦点回到表情按钮，第二次 Escape 不会再经过 textarea。
function composerCancelKey(event: React.KeyboardEvent<HTMLElement>, cancel: () => void, composing: boolean) {
  if (isComposingKey(event, composing)) return
  if (event.key !== 'Escape') return
  event.preventDefault()
  cancel()
}

// 只有输入框负责提交键：Enter 换行，Ctrl/Cmd + Enter 提交。
function composerSubmitKey(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  submit: () => void,
  composing: boolean,
) {
  if (isComposingKey(event, composing)) return
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  submit()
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

function highlightComment(targetId: number, focus = false) {
  const element = document.getElementById(`comment-${targetId}`)
  if (!element) return false
  const reduced = prefersReducedMotion()
  element.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
  if (focus) element.focus({ preventScroll: true })
  element.classList.remove('comment-target-flash')
  void element.offsetWidth
  element.classList.add('comment-target-flash')
  if (!reduced) {
    setTimeout(() => {
      element.classList.remove('comment-target-flash')
    }, 1500)
  }
  return true
}

// 就地编辑：预填当前内容、展开即按内容适配高度并聚焦。
function CommentEditor({
  comment,
  busy,
  draft,
  onSave,
  onCancel,
}: {
  comment: Comment
  busy: boolean
  /** 输入框引用由父组件持有：保存成功后要读一次当前草稿，判断是否还有提交之后的新输入。 */
  draft: React.RefObject<HTMLTextAreaElement | null>
  onSave: (content: string) => void
  onCancel: () => void
}) {
  const emoji = useRef<HTMLButtonElement>(null)
  const composing = useRef(false)
  useLayoutEffect(() => {
    const node = draft.current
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
    const stopWidth = observeInputWidth(node, () => fitTextarea(node))
    return () => {
      stopWidth()
      node.removeEventListener('compositionstart', start)
      node.removeEventListener('compositionend', end)
      composing.current = false
    }
  }, [draft])
  useEffect(() => {
    if (!emoji.current || !draft.current) return
    const detach = attachEmojiButton(emoji.current, draft.current)
    return () => {
      if (typeof detach === 'function') detach()
      closeEmojiPanel(true)
    }
  }, [draft])
  const submit = () => {
    if (busy || !draft.current) return
    onSave(draft.current.value)
  }
  return (
    <form
      className="comment-form comment-edit-form"
      onKeyDown={(event) => composerCancelKey(event, onCancel, composing.current)}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <textarea
        ref={draft}
        className="comment-input"
        aria-label="编辑评论内容"
        defaultValue={comment.content}
        placeholder="修改这条评论…"
        maxLength={500}
        onInput={(event) => fitTextarea(event.currentTarget)}
        onKeyDown={(event) => composerSubmitKey(event, submit, composing.current)}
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
  single = false,
  composerId,
  action,
  onOpenChange,
}: {
  post: Post
  single?: boolean
  composerId?: string
  action?: { seq: number; mode: 'open' | 'toggle' }
  onOpenChange?: (open: boolean) => void
}) {
  const { site } = useApp()
  const [comments, setComments] = useState<Comment[]>([])
  const [expanded, setExpanded] = useState(single)
  const [deleteTarget, setDeleteTarget] = useState<Comment | null>(null)
  const [pendingHighlight, setPendingHighlight] = useState<number | null>(null)
  const [reply, setReply] = useState<Comment | null>(null)
  const [session, setSession] = useState<EditSession | null>(null)
  const [error, setError] = useState('')
  const [editError, setEditError] = useState<{ token: number; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [savingTokens, setSavingTokens] = useState<readonly number[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const showForm = Boolean(site.user) && formOpen
  const [mounted, setMounted] = useState(showForm)
  if (showForm && !mounted) setMounted(true)
  const revealRef = useRef<HTMLDivElement>(null),
    sectionRef = useRef<HTMLElement>(null),
    shellRef = useRef<HTMLDivElement>(null),
    form = useRef<HTMLFormElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    emoji = useRef<HTMLButtonElement>(null)
  const draft = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const showFormRef = useRef(showForm)
  showFormRef.current = showForm
  const prevShowFormRef = useRef(false)
  const collapseModeRef = useRef<'none' | 'reveal' | 'shell'>('none')
  const lastActionSeqRef = useRef(0)
  const commentsCountRef = useRef(comments.length)
  commentsCountRef.current = comments.length
  const edits = useRef(0)
  const submission = useRef<AbortController | null>(null)
  const sessionSeq = useRef(0)
  const savingSet = useRef(new Set<number>())
  const deepLinkTarget = useRef('')
  const owner = useRef({})
  const [focusVersion, setFocusVersion] = useState(0)
  const userId = site.user?.id
  const closeForm = useCallback(() => {
    setReply(null)
    setFormOpen(false)
    closeEmojiPanel(true)
  }, [])
  useEffect(() => {
    onOpenChange?.(showForm)
  }, [showForm, onOpenChange])
  useEffect(() => {
    if (!action || action.seq === lastActionSeqRef.current) return
    lastActionSeqRef.current = action.seq
    if (!userId) return
    if (action.mode === 'toggle' && showFormRef.current) {
      if (reply) {
        setReply(null)
        setFocusVersion((value) => value + 1)
        return
      }
      if (!input.current?.value.trim()) {
        closeForm()
        return
      }
      setFocusVersion((value) => value + 1)
      return
    }
    setReply(null)
    setFormOpen(true)
    setFocusVersion((value) => value + 1)
  }, [action, closeForm, reply, userId])
  useLayoutEffect(() => {
    const reveal = revealRef.current
    const section = sectionRef.current
    const shell = shellRef.current
    const formNode = form.current
    if (!mounted) {
      resetCollapse(reveal)
      collapseModeRef.current = 'none'
      prevShowFormRef.current = false
      return
    }
    const wasOpen = prevShowFormRef.current
    if (showForm === wasOpen) return
    prevShowFormRef.current = showForm

    if (showForm) {
      // 中途打断收起再次展开时，清理已取消的旧草稿与内联高度，按空表单重新测量目标高度。
      if (input.current && shell?.inert) {
        input.current.value = ''
        input.current.style.height = ''
      }
      if (shell) shell.inert = false
      if (commentsCountRef.current === 0) {
        resetCollapse(shell)
        collapseModeRef.current = 'reveal'
        void animateCollapse(reveal, true, {
          content: section,
          openDuration: motionTiming.commentOpen,
          closeDuration: motionTiming.commentClose,
        })
      } else {
        resetCollapse(reveal)
        collapseModeRef.current = 'shell'
        void animateCollapse(shell, true, {
          content: formNode,
          openDuration: motionTiming.commentOpen,
          closeDuration: motionTiming.commentClose,
        })
      }
      return
    }

    if (shell) shell.inert = true
    const finishClose = () => {
      if (!showFormRef.current) setMounted(false)
    }
    if (commentsCountRef.current === 0) {
      resetCollapse(shell)
      collapseModeRef.current = 'reveal'
      void animateCollapse(reveal, false, {
        content: section,
        openDuration: motionTiming.commentOpen,
        closeDuration: motionTiming.commentClose,
        onComplete: finishClose,
      })
    } else {
      resetCollapse(reveal)
      collapseModeRef.current = 'shell'
      void animateCollapse(shell, false, {
        content: formNode,
        openDuration: motionTiming.commentOpen,
        closeDuration: motionTiming.commentClose,
        onComplete: finishClose,
      })
    }
  }, [showForm, mounted])
  useLayoutEffect(() => {
    if (comments.length > 0 && collapseModeRef.current === 'reveal') {
      resetCollapse(revealRef.current)
      collapseModeRef.current = 'none'
      if (!showFormRef.current) setMounted(false)
    }
  }, [comments.length])
  useEffect(() => {
    const reveal = revealRef.current
    return () => {
      if (reveal) disposeAnimations(reveal)
    }
  }, [])
  useEffect(() => {
    return () => {
      submission.current?.abort()
    }
  }, [post.id])
  const [revision, setRevision] = useState(0)
  const location = useLocation()
  const loadSeq = useRef(0)
  useEffect(() => {
    // 只让最新一次读取落地：更早发出的请求不能覆盖已经确认的编辑结果。
    const id = ++loadSeq.current
    const controller = new AbortController()
    const current = () => id === loadSeq.current && !controller.signal.aborted
    api<{ comments: Comment[] }>(`/api/posts/${post.id}/comments`, { signal: controller.signal })
      .then(({ comments }) => {
        if (!current()) return
        setComments(comments)
        setError('')
      })
      .catch((cause) => {
        // 后台刷新失败只提示，不丢弃已经确认的本地结果。
        if (current()) setError(errorMessage(cause))
      })
    return () => controller.abort()
  }, [post.id, revision])
  useEffect(() => {
    const self = owner.current
    return registerCommentsEditor(self, () => {
      closeEmojiPanel(true)
      setSession(null)
      setEditError(null)
    })
  }, [])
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
    const stopWidth = observeInputWidth(node, () => fitTextarea(node))
    return () => {
      stopWidth()
      cleanup()
      if (typeof detach === 'function') detach()
      node.removeEventListener('compositionstart', start)
      node.removeEventListener('compositionend', end)
      composingRef.current = false
      closeEmojiPanel(true)
    }
  }, [site.user, showForm, mounted])
  useEffect(() => {
    if (showForm && userId) input.current?.focus({ preventScroll: true })
  }, [showForm, focusVersion, userId])
  useEffect(() => {
    if (!showForm) return
    const onOutside = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (form.current?.contains(target)) return
      const trigger = target instanceof Element ? target.closest('.post-comment-trigger') : null
      if (trigger && composerId && trigger.getAttribute('aria-controls') === composerId) return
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
    const timer = setTimeout(() => {
      document.addEventListener('click', onOutside)
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('click', onOutside)
    }
  }, [showForm, closeForm, composerId])
  useEffect(() => {
    const idParam = new URLSearchParams(location.search).get('comment')
    if (!idParam) {
      deepLinkTarget.current = ''
      return
    }
    const targetId = Number(idParam)
    // 只在首次定位这条通知（或目标 ID 改变）时跳转：
    // 之后的本地 PUT 落地与后台 GET 都会重建列表，不能重复把焦点抢回被通知的评论。
    const key = `${location.search}|${idParam}`
    if (deepLinkTarget.current === key) return
    const exists = comments.some((item) => item.id === targetId)
    if (!exists) return
    deepLinkTarget.current = key
    if (!single && !expanded && comments.length > 3) {
      setExpanded(true)
      setPendingHighlight(targetId)
      return
    }
    highlightComment(targetId, true)
  }, [comments, location.search, single, expanded])
  useEffect(() => {
    if (pendingHighlight === null) return
    const timer = window.requestAnimationFrame(() => {
      if (highlightComment(pendingHighlight, true)) {
        setPendingHighlight(null)
      }
    })
    return () => window.cancelAnimationFrame(timer)
  }, [pendingHighlight, expanded, comments])
  useEffect(() => {
    if (showForm && !expanded) setExpanded(true)
  }, [showForm, expanded])
  const markSaving = useCallback((token: number, saving: boolean) => {
    if (saving) savingSet.current.add(token)
    else savingSet.current.delete(token)
    setSavingTokens([...savingSet.current])
  }, [])
  const applySaved = useCallback((id: number, saved: Comment) => {
    setComments((previous) =>
      previous.map((item) => {
        if (item.id === id) return { ...item, ...saved }
        // 引用被编辑评论的回复：引用块内容也要立刻跟上，不能等下一次刷新。
        if (item.reply_to === id)
          return {
            ...item,
            reply_content: saved.content,
            reply_author: saved.author ?? item.reply_author,
            replyAvatarUrl: saved.avatarUrl ?? item.replyAvatarUrl,
          }
        return item
      }),
    )
  }, [])
  const startEditing = useCallback((comment: Comment) => {
    const token = ++sessionSeq.current
    setError('')
    setEditError(null)
    setExpanded(true)
    setSession({ id: comment.id, token })
    // 同一页面只保留一个编辑框：其他评论区收到后收起自己的编辑态。
    claimCommentsEditing(owner.current)
  }, [])
  const cancelEditing = useCallback((token: number) => {
    closeEmojiPanel(true)
    setSession((current) => (current && current.token === token ? null : current))
    setEditError((current) => (current && current.token === token ? null : current))
  }, [])
  const saveEditing = useCallback(
    async (comment: Comment, token: number, content: string) => {
      // 同一会话重复点击或重复按快捷键时不再发第二次请求。
      if (savingSet.current.has(token)) return
      if (!content.trim()) {
        setEditError({ token, message: '评论不能为空' })
        return
      }
      markSaving(token, true)
      setEditError((current) => (current && current.token === token ? null : current))
      // 同一评论的在途写入串行化：否则后发的请求可能先落库、先发的后落库，
      // 静默把已确认的修改改回去（同一评论重开后再次保存就会遇到）。
      // 队列按评论 ID 记在模块级：从时间轴进入详情页会重挂载评论区，
      // 实例内的队列看不到另一份实例的在途请求，串行就会失效。
      const write = enqueueCommentWrite(comment.id, () =>
        json<{ ok: boolean; comment: Comment }>(`/api/posts/${post.id}/comments/${comment.id}`, 'PUT', {
          content,
        }),
      )
      try {
        const result = await write
        // 先落地服务端已确认的结果：本条正文、引用它的回复、以及「已编辑」时间。
        applySaved(comment.id, result.comment)
        // 只结束发起这次保存的会话：用户已切到别的评论、或提交后又改了草稿时保留新输入。
        const node = draft.current
        if (!node || node.value === content)
          setSession((current) => (current && current.token === token ? null : current))
        setRevision((n) => n + 1)
      } catch (cause) {
        // 错误只回给发起请求的会话：用户已经切走，就别把上一条的错误显示在新编辑框旁边。
        if (sessionSeq.current === token) setEditError({ token, message: errorMessage(cause) })
      } finally {
        markSaving(token, false)
      }
    },
    [post.id, markSaving, applySaved],
  )
  const activeError = session && editError && editError.token === session.token ? editError.message : error
  const canCollapse = !single && comments.length > 3
  const visibleComments = canCollapse && !expanded ? comments.slice(-2) : comments
  return (
    <div className="comments-reveal" ref={revealRef}>
      <section
        className={`comments${comments.length === 0 ? ' comments-solo' : ''}`}
        ref={sectionRef}
        aria-label="评论"
      >
        {canCollapse && (
          <button
            type="button"
            className="comments-toggle"
            aria-expanded={expanded}
            disabled={Boolean(session) || showForm}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? (
              <>
                <ChevronUp className="icon" size={15} aria-hidden="true" />
                <span>收起评论（共 {comments.length} 条）</span>
              </>
            ) : (
              <>
                <ChevronDown className="icon" size={15} aria-hidden="true" />
                <span>展开全部 {comments.length} 条评论（当前显示最新 2 条）</span>
              </>
            )}
          </button>
        )}
        <div className="comment-list">
          {visibleComments.map((comment) => {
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
            const createdLabel = safeCommentDate
              ? safeCommentDate.toLocaleString('zh-CN')
              : comment.created_at
            const updatedLabel = safeUpdatedDate ? safeUpdatedDate.toLocaleString('zh-CN') : ''
            const editing = session?.id === comment.id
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
                  {editing && session ? (
                    <CommentEditor
                      key={`edit-${session.token}`}
                      comment={comment}
                      busy={savingTokens.includes(session.token)}
                      draft={draft}
                      onSave={(content) => void saveEditing(comment, session.token, content)}
                      onCancel={() => cancelEditing(session.token)}
                    />
                  ) : (
                    <>
                      {comment.reply_content && (
                        <button
                          type="button"
                          className="comment-reply-quote"
                          onClick={() => {
                            const targetId = comment.reply_to
                            if (!targetId) return
                            const hidden =
                              canCollapse && !expanded && !visibleComments.some((c) => c.id === targetId)
                            if (hidden) {
                              setExpanded(true)
                              setPendingHighlight(targetId)
                            } else {
                              highlightComment(targetId, true)
                            }
                          }}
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
                              setFormOpen(true)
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
                              onClick={() => setDeleteTarget(comment)}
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
        {mounted && (
          <div className="comment-composer-shell" ref={shellRef}>
            <form
              className="comment-form"
              id={composerId}
              ref={form}
              onKeyDown={(event) => composerCancelKey(event, closeForm, composingRef.current)}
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
                  setExpanded(true)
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
                <button
                  type="button"
                  className="comment-form-close"
                  aria-label="收起评论框"
                  onClick={closeForm}
                >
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
                  composerSubmitKey(event, () => form.current?.requestSubmit(), composingRef.current)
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
          </div>
        )}
        {activeError && (
          <p className="form-error" role="alert">
            {activeError}
          </p>
        )}
        {deleteTarget && (
          <ConfirmDialog
            title="确定删除这条评论吗？"
            description="删除后将无法恢复这条评论。"
            detail={`${deleteTarget.author}：${deleteTarget.content.slice(0, 60)}${deleteTarget.content.length > 60 ? '…' : ''}`}
            confirmLabel="删除评论"
            cancelLabel="取消"
            busyLabel="正在删除…"
            tone="danger"
            onConfirm={async () => {
              await api(`/api/posts/${post.id}/comments/${deleteTarget.id}`, {
                method: 'DELETE',
              })
              setRevision((n) => n + 1)
            }}
            onClose={() => setDeleteTarget(null)}
          />
        )}
      </section>
    </div>
  )
}
