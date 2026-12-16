import { useCallback, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { stopInlineVideo } from '../../native/inline-video.js'
import { captureGallery } from './effects/gallery'
import { PhotoEffects } from './effects/PhotoEffects'
import { Navigate, useParams } from 'react-router-dom'
import { useApp } from '../../app/AppProviders'
import { useResource } from '../../lib/use-resource'
import { monthKey, type Media, type Post } from '../../lib/types'
import { PostCard } from './PostCard'
import { MediaGrid } from '../../components/media/MediaGrid'
import { BackLink } from '../../components/layout/BackLink'
export function SinglePost() {
  const { id } = useParams(),
    { revision } = useApp()
  const { data, error, loading } = useResource<{ post: Post }>(`/api/posts/${id}`, revision)
  return (
    <>
      <BackLink to="/" label="时间轴" />
      {loading ? (
        <p role="status">正在读取…</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        data && <PostCard key={`${id}-${revision}`} post={data.post} />
      )}
    </>
  )
}
export function Gallery() {
  const { site, revision } = useApp()
  if (site.privateMode && !site.user) return <Navigate to="/" replace />
  return <GalleryContent key={revision} revision={revision} />
}
function GalleryContent({ revision }: { revision: number }) {
  const { data, error, loading } = useResource<{ images: Media[] }>('/api/gallery', revision)
  const [session, setSession] = useState<ReturnType<typeof captureGallery> | null>(null)
  const close = useCallback(() => setSession(null), [])
  const groups = new Map<string, Media[]>()
  for (const item of data?.images || []) {
    const month = item.created_at ? monthKey(item.created_at) : '未知日期'
    groups.set(month, [...(groups.get(month) || []), item])
  }
  return (
    // page-motion 是主标签页面过渡的落点：只包住会随页面切换的正文，
    // 静止态不保留 transform，避免给 fixed/sticky 后代留下包含块。
    <div className="page-motion">
      <div className="journal-heading gallery-heading">
        <div>
          <p className="eyebrow">OUR MOMENTS</p>
          <h1>相册</h1>
          <p>把闪光的瞬间留在这里。</p>
        </div>
      </div>
      {data?.images.some((item) => item.type === 'image') ? (
        <div className="effects-entry">
          <button
            onClick={(event) => {
              // 行内视频收起会改变上方行高，先记录当前照片及其视口位置。
              const current = captureGallery(data.images, event.currentTarget)
              stopInlineVideo()
              setSession(current)
            }}
          >
            <Sparkles className="icon" />
            照片特效
          </button>
        </div>
      ) : data?.images.length ? (
        <p className="gallery-count">当前只有视频，添加照片后可使用照片特效。</p>
      ) : null}
      {session && data && <PhotoEffects session={session} onClose={close} />}
      {loading ? (
        <p role="status">正在读取…</p>
      ) : error ? (
        <p role="alert">{error}</p>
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
        <p className="empty-tip">还没有照片，添加照片后即可使用照片特效。</p>
      )}
    </div>
  )
}
