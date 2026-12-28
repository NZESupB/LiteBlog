import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Lock, MessageCircle, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { useApp, usePostMenu } from '../../app/AppProviders'
import { api, json } from '../../lib/api'
import { parseTime, errorMessage, type Post, type Reaction } from '../../lib/types'
import { MediaGrid } from '../../components/media/MediaGrid'
import { Avatar } from '../../components/Avatar'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { Comments } from '../comments/Comments'
import { revealElement, disposeAnimations } from '../../native/ui/motion.js'
import { Presence } from '../../components/layout/Presence'
const FALLBACK_REACTIONS = [
  '👍',
  '❤️',
  '😂',
  '😍',
  '🎉',
  '😢',
  '😡',
  '👏',
  '🔥',
  '💯',
  '🙌',
  '🥰',
  '😮',
  '🤔',
]

// 时间轴分页追加时既有 post 引用不变；memo 让新页加载、月份高亮切换等父级更新不再重渲染整列卡片。
export const PostCard = memo(function PostCard({ post, single = false }: { post: Post; single?: boolean }) {
  const { site, compose, changed, toast } = useApp()
  const { menu, setPostMenuId } = usePostMenu(post.id)
  const location = useLocation()
  const [commentOpen, setCommentOpen] = useState(false)
  const [commentAction, setCommentAction] = useState<{ seq: number; mode: 'open' | 'toggle' }>({
    seq: 0,
    mode: 'open',
  })
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [reactions, setReactions] = useState(post.reactions)
  const [prevReactions, setPrevReactions] = useState(post.reactions)
  if (post.reactions !== prevReactions) {
    setPrevReactions(post.reactions)
    setReactions(post.reactions)
  }
  const ref = useRef<HTMLElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  const textVisible = !site.privateMode || Boolean(site.user) || Boolean(post.public_text)
  const imagesVisible = !site.privateMode || Boolean(site.user) || Boolean(post.public_images)
  const html = useMemo(
    () =>
      DOMPurify.sanitize(
        marked.parse(post.content, { async: false }),
        imagesVisible
          ? {}
          : {
              FORBID_TAGS: ['img', 'picture', 'video', 'source'],
              FORBID_ATTR: ['background', 'style'],
            },
      ),
    [post.content, imagesVisible],
  )
  useEffect(() => {
    if (location.search.includes('comment='))
      setCommentAction((prev) => ({ seq: prev.seq + 1, mode: 'open' }))
  }, [location.search])
  useEffect(() => {
    const node = ref.current
    if (node) revealElement(node)
    return () => {
      if (node) disposeAnimations(node)
    }
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => {
      setPostMenuId((current) => (current === post.id ? null : current))
    }
    document.addEventListener('click', close)
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        more.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', key)
    }
  }, [menu, post.id, setPostMenuId])
  useEffect(
    () => () => {
      setPostMenuId((current) => (current === post.id ? null : current))
    },
    [post.id, setPostMenuId],
  )
  return (
    <article className={`card post${single ? ' post-single' : ''}`} ref={ref}>
      <div className="post-head">
        <Avatar name={post.author} url={post.avatarUrl} />
        <div className="post-meta">
          <div className="post-author">{post.author}</div>
          <Link className="post-time" to={`/post/${post.id}`}>
            {parseTime(post.created_at).toLocaleString('zh-CN')}
            {post.updated_at !== post.created_at ? ' · 已编辑' : ''}
          </Link>
        </div>
        <div className="post-actions">
          <button
            ref={more}
            type="button"
            className="more-btn"
            aria-label="更多操作"
            aria-controls={`post-actions-${post.id}`}
            aria-expanded={menu}
            onClick={(event) => {
              event.stopPropagation()
              setPostMenuId(menu ? null : post.id)
            }}
          >
            <MoreHorizontal className="icon" size={18} aria-hidden="true" />
          </button>
          <Presence
            open={menu}
            className="post-menu"
            id={`post-actions-${post.id}`}
            onClick={(event) => event.stopPropagation()}
          >
            {textVisible && (
              <button
                type="button"
                className="post-menu-comment"
                onClick={() => {
                  setCommentAction((prev) => ({ seq: prev.seq + 1, mode: 'open' }))
                  setPostMenuId(null)
                }}
              >
                <MessageCircle className="icon" />
                <span>评论</span>
              </button>
            )}
            {post.canEdit && (
              <>
                <button
                  type="button"
                  className="post-menu-comment"
                  onClick={() => {
                    compose(post, more.current)
                    setPostMenuId(null)
                  }}
                >
                  <Pencil className="icon" />
                  <span>编辑</span>
                </button>
                <div className="post-menu-divider" role="separator" />
                <button
                  type="button"
                  className="post-menu-comment is-danger"
                  onClick={() => {
                    setPostMenuId(null)
                    setDeleteOpen(true)
                  }}
                >
                  <Trash2 className="icon" />
                  <span>删除</span>
                </button>
              </>
            )}
            {site.user && (
              <div className="reaction-picker" ref={choices}>
                {(site.reactionEmojis?.length ? site.reactionEmojis : FALLBACK_REACTIONS).map((emoji) => (
                  <button
                    type="button"
                    key={emoji}
                    className="reaction-option"
                    aria-label={`点评 ${emoji}`}
                    onClick={() => {
                      void react(emoji)
                      setPostMenuId(null)
                      more.current?.focus({ preventScroll: true })
                    }}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </Presence>
        </div>
      </div>
      {textVisible && post.content && (
        <div
          className="post-content"
          dangerouslySetInnerHTML={{
            __html: html,
          }}
        />
      )}
      {!textVisible && (
        <p className="private-tip">
          <Lock className="icon" size={14} aria-hidden="true" />
          <span>该内容仅登录后可见</span>
        </p>
      )}
      <MediaGrid items={post.images} />
      {(reactions.length > 0 || (textVisible && site.user)) && (
        <div className="post-foot">
          {!!reactions.length && (
            <div className="reactions">
              {reactions.map((reaction) => (
                <button
                  type="button"
                  className={`reaction${reaction.reacted ? ' active' : ''}`}
                  key={reaction.emoji}
                  aria-pressed={reaction.reacted}
                  disabled={!site.user}
                  onClick={() => react(reaction.emoji)}
                >
                  <span>{reaction.emoji}</span>
                  <small>{reaction.count}</small>
                </button>
              ))}
            </div>
          )}
          {textVisible && site.user && (
            <button
              type="button"
              className={`post-comment-trigger${commentOpen ? ' is-expanded' : ''}`}
              aria-expanded={commentOpen}
              aria-controls={`comment-composer-${post.id}`}
              onClick={() => setCommentAction((prev) => ({ seq: prev.seq + 1, mode: 'toggle' }))}
            >
              <MessageCircle className="icon" size={15} aria-hidden="true" />
              <span>写评论</span>
            </button>
          )}
        </div>
      )}
      {textVisible && (
        <Comments
          post={post}
          single={single}
          composerId={`comment-composer-${post.id}`}
          action={commentAction}
          onOpenChange={setCommentOpen}
        />
      )}
      {deleteOpen && (
        <ConfirmDialog
          title="确定删除这段日常吗？"
          description="删除后将无法恢复这段日常及其配图和评论。"
          detail={
            post.content
              ? `内容摘要：${post.content.slice(0, 60)}${post.content.length > 60 ? '…' : ''}`
              : undefined
          }
          confirmLabel="删除日常"
          cancelLabel="取消"
          busyLabel="正在删除…"
          tone="danger"
          onConfirm={async () => {
            await api(`/api/posts/${post.id}`, { method: 'DELETE' })
            changed()
          }}
          onClose={() => {
            setDeleteOpen(false)
            more.current?.focus({ preventScroll: true })
          }}
        />
      )}
    </article>
  )
  async function react(emoji: string) {
    try {
      const result = await json<{ reactions: Reaction[] }>(`/api/posts/${post.id}/reactions`, 'POST', {
        emoji,
      })
      setReactions(result.reactions)
    } catch (error) {
      toast(errorMessage(error))
    }
  }
})
