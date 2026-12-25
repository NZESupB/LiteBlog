import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { ArrowUp, Calendar, RotateCcw } from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { api } from '../../lib/api'
import { JOURNAL_WRITE_ANCHOR_ID } from '../../lib/dom-ids'
import { dateLabel, monthKey, errorMessage, type Post } from '../../lib/types'
import { PostCard } from '../posts/PostCard'
import { Archive } from './Archive'
import { WriteIcon } from '../../components/WriteIcon'

interface Page {
  posts: Post[]
  hasMore: boolean
  nextCursor: string | null
  total: number
}
export function Timeline() {
  const { site, compose, revision, toast } = useApp()
  const [month, setMonth] = useState('')
  const [page, setPage] = useState<Page>({ posts: [], hasMore: false, nextCursor: null, total: 0 })
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(true)
  const state = useRef({
    cursor: null as string | null,
    more: true,
    busy: false,
    controller: new AbortController(),
    generation: 0,
  })
  const sentinel = useRef<HTMLDivElement>(null)
  const [months, setMonths] = useState<{ month: string; count: number }[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [activeMonth, setActiveMonth] = useState('')
  const load = useCallback(
    async (reset = false) => {
      const current = state.current
      if (current.busy || !current.more) return
      current.busy = true
      setLoading(true)
      setError('')
      const query = new URLSearchParams({ limit: '20', tz: String(-new Date().getTimezoneOffset()) })
      if (current.cursor) query.set('cursor', current.cursor)
      else if (month) query.set('month', month)
      try {
        const next = await api<Page>(`/api/posts?${query}`, { signal: current.controller.signal })
        if (current !== state.current || current.controller.signal.aborted) return
        current.cursor = next.nextCursor
        current.more = next.hasMore
        setPage((previous) => ({ ...next, posts: reset ? next.posts : [...previous.posts, ...next.posts] }))
      } catch (error) {
        if (!current.controller.signal.aborted) setError(errorMessage(error))
      } finally {
        if (current === state.current && !current.controller.signal.aborted) {
          current.busy = false
          setLoading(false)
        }
      }
    },
    [month],
  )
  useEffect(() => {
    const controller = new AbortController()
    state.current = {
      cursor: null,
      more: true,
      busy: false,
      controller,
      generation: state.current.generation + 1,
    }
    setPage({ posts: [], hasMore: false, nextCursor: null, total: 0 })
    void load(true)
    api<{ months: { month: string; count: number }[]; total: number }>(
      `/api/posts/archive?tz=${-new Date().getTimezoneOffset()}`,
      { signal: controller.signal },
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setMonths(data.months)
          setTotal(data.total)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) toast(errorMessage(error))
      })
    return () => controller.abort()
  }, [load, revision, toast])
  useEffect(() => {
    if (!sentinel.current || loading || error || !page.hasMore) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void load()
      },
      { rootMargin: '0px 0px 400px' },
    )
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [loading, error, page.hasMore, load])
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) setActiveMonth((entry.target as HTMLElement).dataset.month || '')
      },
      { rootMargin: '-10% 0px -60% 0px' },
    )
    document.querySelectorAll('.day-group').forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [page.posts])
  // 滚动经过月份边界会更新 activeMonth；分组只随数据变化重算，不在每次高亮切换时重建。
  const groups = useMemo(() => {
    const result = new Map<string, Post[]>()
    for (const post of page.posts) {
      const label = dateLabel(post.created_at)
      const group = result.get(label)
      if (group) group.push(post)
      else result.set(label, [post])
    }
    return result
  }, [page.posts])
  const selectedMonthMeta = month ? months.find((item) => item.month === month) : null
  const monthLabel = month ? `${month.slice(0, 4)}年${Number(month.slice(5))}月` : ''
  const initialLoading = loading && !page.posts.length
  return (
    <>
      {/* page-motion 只包住随页切换的正文；归档导航与回到顶部是 fixed 定位，
          必须留在过渡层之外，动画期间的位移变换才不会给它们建立包含块。 */}
      <div className="page-motion">
        <div className="journal-heading">
          <div>
            <h1>日常手记</h1>
            <p className="journal-subtitle">
              <span>把普通的一天，留给以后再看。</span>
              {total !== null && <span className="journal-count">{total} 篇日常</span>}
            </p>
          </div>
          <div className="journal-heading-actions">
            {site.user && (
              <button
                className="write-trigger"
                id={JOURNAL_WRITE_ANCHOR_ID}
                type="button"
                onClick={(event) => compose(null, event.currentTarget)}
              >
                <WriteIcon />
                <span>写日常</span>
              </button>
            )}
          </div>
        </div>
        {month && (
          <div className="filter-bar" role="status">
            <span className="filter-bar-text">
              <Calendar className="icon" size={15} aria-hidden="true" />
              <span>
                正在筛选 · <strong>{monthLabel}</strong>
                {selectedMonthMeta ? `（${selectedMonthMeta.count} 篇）` : ''}
              </span>
            </span>
            <button type="button" className="btn-outline filter-bar-reset" onClick={() => setMonth('')}>
              <RotateCcw className="icon" size={14} aria-hidden="true" />
              <span>回到最新</span>
            </button>
          </div>
        )}
        <div className="post-list">
          {initialLoading
            ? Array.from({ length: 3 }, (_, index) => (
                <div className="post-skeleton" key={index} aria-hidden="true">
                  <div className="post-skeleton-head">
                    <span className="skeleton-block skeleton-avatar" />
                    <div className="post-skeleton-meta">
                      <span className="skeleton-block skeleton-name" />
                      <span className="skeleton-block skeleton-time" />
                    </div>
                  </div>
                  <div className="post-skeleton-lines">
                    <span className="skeleton-block" />
                    <span className="skeleton-block short" />
                  </div>
                </div>
              ))
            : [...groups].map(([label, posts]) => (
                <section key={label} className="day-group" data-month={monthKey(posts[0].created_at)}>
                  <h2 className="date-divider">{label}</h2>
                  {posts.map((post) => (
                    <PostCard post={post} key={post.id} />
                  ))}
                </section>
              ))}
        </div>
        {!loading && !page.posts.length && !error && (
          <div className="journal-empty">
            <div className="journal-empty-frame">
              <img src="/images/journal-cover.jpg" alt="" />
            </div>
            <h2>{month ? `${monthLabel}暂无记录` : '日常，等你落笔'}</h2>
            <p>{month ? '换一个月份看看，或回到最新的日常。' : '写下一句话，或者留下一张照片。'}</p>
            {month ? (
              <button type="button" className="btn-outline" onClick={() => setMonth('')}>
                回到最新
              </button>
            ) : (
              site.user && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={(event) => compose(null, event.currentTarget)}
                >
                  <WriteIcon />
                  <span>写下第一篇</span>
                </button>
              )
            )}
          </div>
        )}
        <div ref={sentinel} className="load-more" aria-live="polite">
          {loading ? (
            <span className="load-more-status">
              <span className="pulse-dot" aria-hidden="true" />
              <span>正在读取…</span>
            </span>
          ) : error ? (
            <div className="inline-error-card" role="alert">
              <p>{error}</p>
              <button type="button" className="btn-outline" onClick={() => load(!page.posts.length)}>
                重新加载
              </button>
            </div>
          ) : page.hasMore ? (
            <button type="button" className="btn-outline" onClick={() => load()}>
              加载更多
            </button>
          ) : page.posts.length ? (
            <span className="load-more-end">已经到最初的日常了</span>
          ) : (
            ''
          )}
        </div>
      </div>
      <Archive
        months={months}
        active={month || activeMonth}
        filtering={Boolean(month)}
        onPick={(value) => {
          setMonth(value)
          setActiveMonth(value)
          window.scrollTo({ top: 0 })
        }}
      />
      <button
        type="button"
        className="to-top"
        aria-label="回到顶部"
        onClick={() => window.scrollTo({ top: 0 })}
      >
        <ArrowUp className="icon" size={18} aria-hidden="true" />
      </button>
    </>
  )
}
