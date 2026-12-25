import { useCallback, useState } from 'react'
import { AlertCircle, Film, Images, Sparkles } from 'lucide-react'
import { stopInlineVideo } from '../../native/inline-video.js'
import { captureGallery } from './effects/gallery'
import { PhotoEffects } from './effects/PhotoEffects'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useApp } from '../../app/AppProviders'
import { useResource } from '../../lib/use-resource'
import { dateLabel, monthKey, type Media, type Post } from '../../lib/types'
import { PostCard } from './PostCard'
import { MediaGrid } from '../../components/media/MediaGrid'
import { BackLink } from '../../components/layout/BackLink'

export function SinglePost() {
  const { id } = useParams(),
    { revision } = useApp()
  const [retry, setRetry] = useState(0)
  const { data, error, loading } = useResource<{ post: Post }>(`/api/posts/${id}`, revision + retry)
  return (
    <div className="page-motion single-post-page">
      <div className="single-post-bar">
        <BackLink to="/" label="时间轴" />
        {data?.post && <span className="single-post-date">{dateLabel(data.post.created_at)}</span>}
      </div>
      {loading ? (
        <div className="post-skeleton" role="status">
          <div className="load-more-status">
            <span className="pulse-dot" aria-hidden="true" />
            <span>正在读取…</span>
          </div>
          <div className="post-skeleton-head">
            <span className="skeleton-block skeleton-avatar" />
            <div className="post-skeleton-meta">
              <span className="skeleton-block skeleton-name" />
              <span className="skeleton-block skeleton-time" />
            </div>
          </div>
          <div className="post-skeleton-lines">
            <span className="skeleton-block" />
            <span className="skeleton-block" />
            <span className="skeleton-block short" />
          </div>
        </div>
      ) : error ? (
        <div className="inline-error-card single-post-error" role="alert">
          <span className="inline-error-icon" aria-hidden="true">
            <AlertCircle className="icon" size={20} />
          </span>
          <p>{error}</p>
          <div className="inline-error-actions">
            <button type="button" className="btn-outline" onClick={() => setRetry((n) => n + 1)}>
              重新加载
            </button>
            <Link to="/" className="btn-ghost">
              返回时间轴
            </Link>
          </div>
        </div>
      ) : (
        data && <PostCard key={`${id}-${revision}-${retry}`} post={data.post} single />
      )}
    </div>
  )
}

export function Gallery() {
  const { site, revision } = useApp()
  if (site.privateMode && !site.user) return <Navigate to="/" replace />
  return <GalleryContent key={revision} revision={revision} />
}

function GalleryContent({ revision }: { revision: number }) {
  const [retry, setRetry] = useState(0)
  const { data, error, loading } = useResource<{ images: Media[] }>('/api/gallery', revision + retry)
  const [session, setSession] = useState<ReturnType<typeof captureGallery> | null>(null)
  const close = useCallback(() => setSession(null), [])
  const groups = new Map<string, Media[]>()
  for (const item of data?.images || []) {
    const month = item.created_at ? monthKey(item.created_at) : '未知日期'
    groups.set(month, [...(groups.get(month) || []), item])
  }
  const hasPhotos = Boolean(data?.images.some((item) => item.type === 'image'))
  const hasOnlyVideos = Boolean(data?.images.length && !hasPhotos)
  return (
    // page-motion 是主标签页面过渡的落点：只包住会随页面切换的正文，
    // 静止态不保留 transform，避免给 fixed/sticky 后代留下包含块。
    <div className="page-motion">
      <div className="journal-heading gallery-heading">
        <div>
          <p className="eyebrow">OUR MOMENTS</p>
          <h1>相册</h1>
          <p className="journal-subtitle">
            <span>把闪光的瞬间留在这里。</span>
            {data?.images.length ? <span className="journal-count">{data.images.length} 项媒体</span> : null}
          </p>
        </div>
        {hasPhotos && data && (
          <div className="effects-entry">
            <button
              type="button"
              onClick={(event) => {
                // 行内视频收起会改变上方行高，先记录当前照片及其视口位置。
                const current = captureGallery(data.images, event.currentTarget)
                stopInlineVideo()
                setSession(current)
              }}
            >
              <Sparkles className="icon" />
              <span>照片特效</span>
            </button>
          </div>
        )}
      </div>
      {hasOnlyVideos && (
        <div className="gallery-video-note">
          <Film className="icon" size={15} aria-hidden="true" />
          <span>当前只有视频，添加照片后可使用照片特效。</span>
        </div>
      )}
      {session && data && <PhotoEffects session={session} onClose={close} />}
      {loading ? (
        <div className="gallery-loading" role="status">
          <div className="load-more-status">
            <span className="pulse-dot" aria-hidden="true" />
            <span>正在读取…</span>
          </div>
          <div className="gallery-grid" aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => (
              <span className="skeleton-block gallery-skeleton-tile" key={index} />
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="inline-error-card" role="alert">
          <span className="inline-error-icon" aria-hidden="true">
            <AlertCircle className="icon" size={20} />
          </span>
          <p>{error}</p>
          <button type="button" className="btn-outline" onClick={() => setRetry((n) => n + 1)}>
            重新加载
          </button>
        </div>
      ) : data?.images.length ? (
        <div className="gallery-page">
          {[...groups].map(([month, items]) => (
            <section className="gallery-month" key={month}>
              <h2 className="gallery-month-heading">
                <span>
                  {month === '未知日期' ? month : `${month.slice(0, 4)}年${Number(month.slice(5))}月`}
                </span>
                <span className="gallery-month-count">{items.length}</span>
              </h2>
              <MediaGrid items={items} gallery />
            </section>
          ))}
        </div>
      ) : (
        <div className="gallery-empty">
          <span className="empty-symbol" aria-hidden="true">
            <Images className="icon" />
          </span>
          <h2>相册还是空的</h2>
          <p>发布带照片或视频的日常后，它们会自动收录在这里。</p>
        </div>
      )}
    </div>
  )
}
