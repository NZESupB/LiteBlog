import { useEffect, useRef, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Database, Globe, HardDrive, SlidersHorizontal, Sparkles, User } from 'lucide-react'
import { BackLink } from './BackLink'

interface SettingsNavItem {
  to: string
  label: string
  icon: typeof SlidersHorizontal
  aliases?: string[]
}

const PERSONAL_NAV: SettingsNavItem[] = [
  { to: '/settings', label: '设置概览', icon: SlidersHorizontal },
  { to: '/settings/profile', label: '账号与资料', icon: User, aliases: ['/account'] },
]

const SYSTEM_NAV: SettingsNavItem[] = [
  { to: '/settings/site', label: '站点设置', icon: Globe },
  { to: '/settings/ai', label: 'AI 设置', icon: Sparkles },
  { to: '/settings/storage', label: '媒体存储', icon: HardDrive },
  { to: '/settings/backup', label: '备份与恢复', icon: Database },
]

const ALL_SETTINGS_NAV: SettingsNavItem[] = [...PERSONAL_NAV, ...SYSTEM_NAV]

function isNavActive(pathname: string, item: SettingsNavItem): boolean {
  if (pathname === item.to) return true
  return Boolean(item.aliases?.includes(pathname))
}

export function SettingsPage({
  title,
  description,
  backTo,
  backLabel,
  account = false,
  children,
}: {
  title: string
  description: string
  backTo: string
  backLabel: string
  account?: boolean
  children: ReactNode
}) {
  const { pathname } = useLocation()
  const activeMobilePillRef = useRef<HTMLAnchorElement>(null)

  useEffect(() => {
    const pill = activeMobilePillRef.current
    const container = pill?.parentElement
    if (!pill || !container || container.scrollWidth <= container.clientWidth) return
    const targetLeft = pill.offsetLeft - (container.clientWidth - pill.offsetWidth) / 2
    container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'auto' })
  }, [pathname])

  return (
    <div className={`settings-shell ${account ? 'account-page' : 'settings-page'}`}>
      <div className="settings-shell-bar">
        <BackLink to={backTo} label={backLabel} />
      </div>

      {/* 平板与移动端：顶部可横滑子导航胶囊条 */}
      <nav className="settings-subnav-mobile" aria-label="设置子导航">
        {ALL_SETTINGS_NAV.map((item) => {
          const Icon = item.icon
          const active = isNavActive(pathname, item)
          return (
            <Link
              key={item.to}
              ref={active ? activeMobilePillRef : undefined}
              to={item.to}
              className={`settings-subnav-pill${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
            >
              <Icon className="icon" aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          )
        })}
      </nav>

      <div className="settings-shell-grid">
        {/* 桌面端：左侧 220px 粘性侧栏 */}
        <aside className="settings-shell-sidebar" aria-label="设置侧栏导航">
          <div className="settings-nav-group">
            <div className="settings-nav-group-label">个人与偏好</div>
            {PERSONAL_NAV.map((item) => {
              const Icon = item.icon
              const active = isNavActive(pathname, item)
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`settings-nav-item${active ? ' active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon className="icon" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </div>
          <div className="settings-nav-group">
            <div className="settings-nav-group-label">系统管理</div>
            {SYSTEM_NAV.map((item) => {
              const Icon = item.icon
              const active = isNavActive(pathname, item)
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`settings-nav-item${active ? ' active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon className="icon" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </div>
        </aside>

        {/* 主配置舞台 */}
        <div className="settings-shell-stage">
          <header className="settings-page-heading">
            <h1>{title}</h1>
            <p>{description}</p>
          </header>
          {children}
        </div>
      </div>
    </div>
  )
}
