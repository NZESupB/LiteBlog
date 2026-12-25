import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Bell, Heart, Image, List, LogOut, Settings, User } from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { api } from '../../lib/api'
import { JOURNAL_WRITE_ANCHOR_ID } from '../../lib/dom-ids'
import { errorMessage, parseTime, type Notice } from '../../lib/types'
import { NotificationToggle } from '../../features/settings/Settings'
import { Presence } from './Presence'
import { WriteIcon } from '../WriteIcon'
import { Avatar } from '../Avatar'
import {
  animateElement,
  animatePresence,
  cancelFlip,
  disposeAnimations,
  flipSiblings,
  motionEasing,
  motionTiming,
  prefersReducedMotion,
} from '../../native/ui/motion.js'

type LayoutTrack = 'reading' | 'gallery' | 'settings' | 'auth'

function getLayoutTrack(pathname: string): LayoutTrack {
  if (pathname === '/gallery') return 'gallery'
  if (pathname === '/login') return 'auth'
  if (pathname === '/account' || pathname === '/settings' || pathname.startsWith('/settings/')) {
    return 'settings'
  }
  return 'reading'
}

function formatRelativeNoticeTime(value: string): string {
  const timestamp = parseTime(value).getTime()
  if (Number.isNaN(timestamp)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay} 天前`
  const date = new Date(timestamp)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { site, compose, notifications, refresh, changed, toast } = useApp()
  const location = useLocation(),
    navigate = useNavigate()
  const header = useRef<HTMLElement>(null),
    sentinel = useRef<HTMLDivElement>(null)
  const segments = useRef<HTMLDivElement>(null)
  const capsule = useRef<HTMLSpanElement>(null)
  const bellBtnRef = useRef<HTMLButtonElement>(null)
  const userBtnRef = useRef<HTMLButtonElement>(null)
  // 切换前胶囊的真实位置：被打断时新节点要接着它走，而不是从上一段的终点跳过去。
  const capsuleAnchor = useRef<{ index: number; left: number | null } | null>(null)
  const capsuleAnimation = useRef<{
    node: HTMLSpanElement
    animation: { finished: Promise<unknown>; cancel: (status?: string) => void }
  } | null>(null)
  const [menu, setMenu] = useState<'user' | 'bell' | null>(null),
    [items, setItems] = useState<Notice[]>([])
  const menuRef = useRef<'user' | 'bell' | null>(null)
  menuRef.current = menu
  const writeSlot = useRef<HTMLSpanElement>(null)
  const [unread, setUnread] = useState(0)
  const userId = site.user?.id
  const track = getLayoutTrack(location.pathname)

  const closeMenu = useCallback((restoreFocus = false) => {
    const activeMenu = menuRef.current
    if (!activeMenu) return
    setMenu(null)
    if (restoreFocus) {
      if (activeMenu === 'bell') bellBtnRef.current?.focus({ preventScroll: true })
      else if (activeMenu === 'user') userBtnRef.current?.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const slot = writeSlot.current!
    // 相邻的导航与用户区在入口出现/消失时用 transform 让位（FLIP），布局只在开始时变一次。
    const neighbours = [...slot.parentElement!.children].filter((node) => node !== slot) as HTMLElement[]
    let visible = false
    const showSlot = (show: boolean) => {
      if (show === visible) return
      visible = show
      if (show) {
        flipSiblings(
          neighbours,
          () =>
            void animatePresence(slot, true, {
              className: 'header-write-presence',
              duration: motionTiming.headerWrite,
            }),
          { duration: motionTiming.headerWrite },
        )
        return
      }
      // 先在原位快速淡出，再把位置让出来，避免入口还没消失就被旁边元素盖住；两段合计与入场接近。
      void animatePresence(slot, false, {
        className: 'header-write-presence',
        duration: motionTiming.headerWrite / 2,
        hidden: false,
        onComplete() {
          if (visible) return
          flipSiblings(neighbours, () => (slot.hidden = true), { duration: motionTiming.release })
        },
      })
    }
    void animatePresence(slot, false, { className: 'header-write-presence', immediate: true })
    const source = document.getElementById(JOURNAL_WRITE_ANCHOR_ID)
    if (location.pathname !== '/' || !userId || !source) return
    const headerHeight = Math.round(header.current!.getBoundingClientRect().height)
    const observer = new IntersectionObserver(([entry]) => showSlot(!entry.isIntersecting), {
      rootMargin: `-${headerHeight + 8}px 0px 0px 0px`,
    })
    observer.observe(source)
    return () => {
      observer.disconnect()
      visible = false
      void animatePresence(slot, false, { className: 'header-write-presence', immediate: true })
      disposeAnimations(slot)
      cancelFlip(neighbours)
    }
  }, [location.pathname, userId])

  useEffect(() => {
    const onOutsideClick = () => closeMenu(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menuRef.current) {
        event.preventDefault()
        closeMenu(true)
      }
    }
    document.addEventListener('click', onOutsideClick)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('click', onOutsideClick)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [closeMenu])

  useEffect(() => {
    if (!header.current || !sentinel.current) return
    const resize = new ResizeObserver(() =>
      document.documentElement.style.setProperty(
        '--header-h',
        `${Math.round(header.current!.getBoundingClientRect().height)}px`,
      ),
    )
    const observer = new IntersectionObserver(([entry]) =>
      header.current?.classList.toggle('is-scrolled', !entry.isIntersecting),
    )
    resize.observe(header.current)
    observer.observe(sentinel.current)
    return () => {
      resize.disconnect()
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    if (!site.user) {
      setItems([])
      return
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const data = await api<{ items: Notice[] }>('/api/notifications', { signal: controller.signal })
        if (!controller.signal.aborted) {
          setItems(data.items)
          setUnread(data.items.length)
        }
      } catch (error) {
        if (!controller.signal.aborted) toast(errorMessage(error))
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 60000)
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [site.user, toast])

  useEffect(() => {
    setMenu(null)
  }, [location.pathname])

  // 顶栏分段导航的胶囊指示器：只度量当前激活项，静止态由 left/width 直接落位，
  // 切换时用一段 transform 位移接上，复用 selection 时长与 out 缓动。
  const navIndex = location.pathname === '/' ? 0 : location.pathname === '/gallery' ? 1 : -1
  const navIndexRef = useRef(navIndex)
  navIndexRef.current = navIndex
  // 换页时胶囊节点会换成新的，所以要在提交之前把旧节点的真实位置量下来：
  // 动画被打断时（连点两个标签）新一段从当时的实际位置接续，而不是从上一段目标位置起跳。
  const anchor = capsuleAnchor.current
  if (!anchor || anchor.index !== navIndex) {
    const node = capsule.current
    capsuleAnchor.current = {
      index: navIndex,
      left: node && !node.hidden ? node.getBoundingClientRect().left : null,
    }
  }
  const placeCapsule = useCallback((animate: boolean) => {
    const container = segments.current,
      node = capsule.current
    if (!container || !node) return
    // 旧节点（可能还在动画中）已被换下：先取消它的动画，别让游离节点继续跑。
    const previous = capsuleAnimation.current
    if (previous && previous.node !== node) {
      previous.animation.cancel('interrupted')
      capsuleAnimation.current = null
    }
    const index = navIndexRef.current
    const links = container.querySelectorAll<HTMLElement>('a')
    const target = index < 0 ? undefined : links[index]
    // 非主标签路由、或分段导航被窄屏隐藏时，指示器直接隐藏且不保留位移。
    if (!target || !target.offsetWidth || !container.getClientRects().length) {
      node.hidden = true
      capsuleAnchor.current = { index, left: null }
      node.style.transform = ''
      return
    }
    node.hidden = false
    const nextLeft = target.offsetLeft
    node.style.width = `${target.offsetWidth}px`
    node.style.height = `${target.offsetHeight}px`
    node.style.top = `${target.offsetTop}px`
    node.style.left = `${nextLeft}px`
    // 起点取切换瞬间的实际位置；还没有可接续的位置（首次挂载、从非主标签进入）就直接落位。
    const captured = capsuleAnchor.current
    const fromLeft = captured && captured.index === index ? captured.left : null
    capsuleAnchor.current = { index, left: null }
    const offset = fromLeft === null ? 0 : fromLeft - container.getBoundingClientRect().left - nextLeft
    const running = capsuleAnimation.current?.node === node ? capsuleAnimation.current : null
    // 每个标签一个全新节点，本地 Motion 不会因上一次的终值缓存而把这段滑移判成「没变化」。
    if (!animate || !offset || prefersReducedMotion() || running) {
      node.style.transform = 'translateX(0px)'
      return
    }
    const animation = animateElement(
      node,
      { transform: 'translateX(0px)' },
      {
        initial: { transform: `translateX(${offset}px)` },
        duration: motionTiming.selection,
        easing: motionEasing.out,
      },
    )
    capsuleAnimation.current = { node, animation }
    void animation.finished.then(() => {
      if (capsuleAnimation.current?.animation === animation) capsuleAnimation.current = null
    })
  }, [])

  useLayoutEffect(() => {
    placeCapsule(true)
  }, [navIndex, site.user, placeCapsule])

  useEffect(() => {
    // 字号/字体在加载后到位会改变链接宽度：重排但不再补播位移。
    const settle = () => placeCapsule(false)
    window.addEventListener('resize', settle)
    document.fonts?.ready.then(settle).catch(() => {})
    return () => window.removeEventListener('resize', settle)
  }, [placeCapsule])

  return (
    <>
      <div className="top-material-sentinel" ref={sentinel} />
      <header className="site-header" ref={header}>
        <div className="header-inner">
          <div className="site-brand">
            <Link className="site-title" to="/">
              <span className="site-heart">
                <Heart className="icon" />
              </span>
              <span className="site-name">{site.title}</span>
            </Link>
            {site.anniversary && <DayProgress anniversary={site.anniversary} />}
          </div>
          <nav className="site-nav" aria-label="主要导航">
            <div className="nav-segments" ref={segments}>
              <span
                key={navIndex}
                className="nav-segments-indicator"
                ref={capsule}
                aria-hidden="true"
                hidden
              />
              <NavLink end to="/">
                时间轴
              </NavLink>
              <NavLink to="/gallery">相册</NavLink>
            </div>
            <span ref={writeSlot} className="header-write-slot" id="headerWriteSlot" hidden>
              <button
                className="write-trigger header-write"
                id="headerWrite"
                type="button"
                onClick={(event) => compose(null, event.currentTarget)}
              >
                写日常
              </button>
            </span>
            <span id="userArea">
              {site.user ? (
                <>
                  <button
                    ref={bellBtnRef}
                    type="button"
                    className="bell-btn"
                    aria-label={`通知${unread ? `，${unread}条未读` : ''}`}
                    aria-controls="bellDropdown"
                    aria-expanded={menu === 'bell'}
                    onClick={(event) => {
                      event.stopPropagation()
                      const opening = menu !== 'bell'
                      setMenu(opening ? 'bell' : null)
                      if (opening)
                        void api('/api/notifications/read', { method: 'POST' })
                          .then(() => setUnread(0))
                          .catch((error) => toast(errorMessage(error)))
                    }}
                  >
                    <Bell className="icon" />
                    {!!unread && <span className="bell-badge">{unread}</span>}
                  </button>
                  <button
                    ref={userBtnRef}
                    type="button"
                    className="avatar-btn"
                    aria-label="账号菜单"
                    aria-controls="userDropdown"
                    aria-expanded={menu === 'user'}
                    onClick={(event) => {
                      event.stopPropagation()
                      setMenu(menu === 'user' ? null : 'user')
                    }}
                  >
                    <Avatar name={site.user.name} url={site.user.avatarUrl} className="small" />
                  </button>
                  <Presence
                    id="bellDropdown"
                    open={menu === 'bell'}
                    className="dropdown bell-dropdown"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <div className="dropdown-name">
                      <span>新评论</span>
                      {items.length > 0 && <span className="status-pill">{items.length}</span>}
                    </div>
                    {items.length ? (
                      items.map((item) => (
                        <Link
                          key={item.id}
                          className="bell-item"
                          to={`/post/${item.post_id}?comment=${item.id}`}
                          onClick={() => closeMenu(false)}
                        >
                          <Avatar name={item.author} className="bell-avatar" />
                          <span className="bell-item-body">
                            <span className="bell-item-head">
                              <strong className="bell-item-author">{item.author}</strong>
                              <span className="bell-item-time">
                                {formatRelativeNoticeTime(item.created_at)}
                              </span>
                            </span>
                            <span className="bell-item-line">{item.content}</span>
                          </span>
                        </Link>
                      ))
                    ) : (
                      <div className="bell-empty">暂无新评论</div>
                    )}
                    <div className="bell-footer">
                      <NotificationToggle inMenu />
                    </div>
                  </Presence>
                  <Presence
                    id="userDropdown"
                    open={menu === 'user'}
                    className="dropdown"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <div className="dropdown-name">{site.user.name}</div>
                    <Link to="/account" className="dropdown-item" onClick={() => closeMenu(false)}>
                      <User className="icon" />
                      <span>账号设置</span>
                    </Link>
                    <Link to="/settings" className="dropdown-item" onClick={() => closeMenu(false)}>
                      <Settings className="icon" />
                      <span>设置</span>
                    </Link>
                    <NotificationToggle inMenu />
                    <button
                      type="button"
                      className="dropdown-item logout"
                      onClick={async () => {
                        closeMenu(false)
                        try {
                          await notifications.disable()
                          await api('/api/logout', { method: 'POST' })
                          await refresh()
                          changed()
                          navigate('/')
                        } catch (error) {
                          toast(errorMessage(error))
                        }
                      }}
                    >
                      <LogOut className="icon" />
                      <span>退出登录</span>
                    </button>
                  </Presence>
                </>
              ) : (
                <Link to="/login" className="btn-ghost">
                  登录
                </Link>
              )}
            </span>
          </nav>
        </div>
      </header>
      <main id="main" className="container" data-track={track}>
        {children}
      </main>
      <nav className="mobile-nav" aria-label="主要导航">
        <NavLink to="/" end>
          <span className="mobile-nav-icon">
            <List className="icon" />
          </span>
          <span>时间轴</span>
        </NavLink>
        <NavLink to="/gallery">
          <span className="mobile-nav-icon">
            <Image className="icon" />
          </span>
          <span>相册</span>
        </NavLink>
        <a
          className="mobile-compose"
          href="#/"
          aria-label="写日常"
          onClick={(event) => {
            event.preventDefault()
            compose(null, event.currentTarget)
          }}
        >
          <span>
            <WriteIcon />
          </span>
          <span>写日常</span>
        </a>
        <NavLink to="/settings">
          <span className="mobile-nav-icon">
            <Settings className="icon" />
          </span>
          <span>设置</span>
        </NavLink>
      </nav>
    </>
  )
}

// 纪念日进度胶囊自带时钟，30 秒粒度足够；避免整个顶栏每秒重渲染。
function DayProgress({ anniversary }: { anniversary: string }) {
  const [clock, setClock] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  const day = new Date(clock),
    midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const progress = (clock - midnight) / 86400000
  const days = Math.floor((midnight - new Date(`${anniversary}T00:00:00`).getTime()) / 86400000) + 1
  if (days <= 0) return null
  return (
    <div className={`days${progress > 0.5 ? ' is-filled' : ''}`}>
      <span
        className="day-progress"
        role="progressbar"
        aria-label="到下一天的进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.floor(progress * 100)}
        style={{ '--day-progress': progress } as React.CSSProperties}
      >
        <span className="day-progress-fill" aria-hidden="true" />
        <span className="day-progress-label">
          <strong>{days}天</strong>
        </span>
      </span>
    </div>
  )
}
