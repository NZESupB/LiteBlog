import { useRef, useState } from 'react'

function clampBubbleY(y: number) {
  if (typeof window === 'undefined') return y
  return Math.max(76, Math.min(window.innerHeight - 104, y))
}

export function Archive({
  months,
  active,
  filtering = false,
  onPick,
}: {
  months: { month: string; count: number }[]
  active: string
  filtering?: boolean
  onPick: (month: string) => void
}) {
  // 刻度条是 fixed 定位，拖动期间几何不变：按下时量一次各刻度中心，移动时只做比较，
  // 避免每个 pointermove 对全部刻度调用 getBoundingClientRect。
  const drag = useRef<{
    start: string
    current: string
    moved: boolean
    centers: { month: string; y: number }[]
  } | null>(null)
  const [preview, setPreview] = useState('')
  const [previewY, setPreviewY] = useState(0)
  if (months.length < 2) return null
  const title = (month: string) => `${month.slice(0, 4)}年${Number(month.slice(5))}月`
  const isYearStart = (index: number) =>
    !index || months[index - 1].month.slice(0, 4) !== months[index].month.slice(0, 4)
  return (
    <>
      <nav className="archive-outline" aria-label="按月归档">
        {filtering && (
          <button type="button" className="archive-latest" onClick={() => onPick('')}>
            回到最新
          </button>
        )}
        {months.map(({ month, count }, index) => (
          <div key={month}>
            {isYearStart(index) && <h3 className="archive-year">{month.slice(0, 4)}</h3>}
            <button
              type="button"
              className={active === month ? 'here' : ''}
              aria-current={active === month ? 'date' : undefined}
              onClick={() => onPick(month)}
            >
              <span>{Number(month.slice(5))}月</span>
              <span className="archive-count">{count}</span>
            </button>
          </div>
        ))}
      </nav>
      <nav
        className="archive-rail"
        aria-label="拖动跳转月份"
        style={{ touchAction: 'none' }}
        onPointerDown={(event) => {
          const month = (event.target as HTMLElement).closest<HTMLElement>('[data-month]')?.dataset.month
          if (!month) return
          const centers = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-month]')].map(
            (node) => {
              const rect = node.getBoundingClientRect()
              return { month: node.dataset.month || '', y: rect.top + rect.height / 2 }
            },
          )
          drag.current = { start: month, current: month, moved: false, centers }
          setPreview(month)
          setPreviewY(clampBubbleY(event.clientY))
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            /* 指针已结束时不捕获。 */
          }
        }}
        onPointerMove={(event) => {
          if (!drag.current) return
          const { centers } = drag.current
          const nearest = centers.reduce(
            (best, center) =>
              Math.abs(center.y - event.clientY) < Math.abs(best.y - event.clientY) ? center : best,
            centers[0],
          )
          const month = nearest?.month
          if (month) {
            drag.current.current = month
            drag.current.moved ||= month !== drag.current.start
            setPreview(month)
            setPreviewY(clampBubbleY(nearest.y))
          }
        }}
        onPointerUp={() => {
          if (drag.current) onPick(drag.current.current)
          drag.current = null
          setPreview('')
        }}
        onPointerCancel={() => {
          drag.current = null
          setPreview('')
        }}
      >
        {months.map(({ month }, index) => (
          <button
            type="button"
            key={month}
            data-month={month}
            aria-label={title(month)}
            className={active === month ? 'here' : ''}
            onClick={(event) => {
              if (event.detail === 0) onPick(month)
            }}
          >
            <span
              className={`archive-tick${isYearStart(index) ? ' is-year-start' : ''}`}
              aria-hidden="true"
            />
          </button>
        ))}
      </nav>
      {preview && (
        <div className="archive-bubble" role="status" style={{ top: `${previewY}px` }}>
          {title(preview)}
        </div>
      )}
    </>
  )
}
