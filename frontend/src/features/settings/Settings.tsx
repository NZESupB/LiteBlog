import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link, Navigate, useLocation, useParams } from 'react-router-dom'
import {
  AlertTriangle,
  Bell,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Database,
  Globe,
  HardDrive,
  Sparkles,
} from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { json } from '../../lib/api'
import { useAsyncAction } from '../../lib/use-async-action'
import { useResource } from '../../lib/use-resource'
import { ApiConfigCard } from './ApiConfigCard'
import { Backup } from './Backup'
import { ResidualFiles } from './ResidualFiles'
import { animateElement, disposeAnimations, motionTiming } from '../../native/ui/motion.js'
import { SettingsPage } from '../../components/layout/SettingsPage'
import { Avatar } from '../../components/Avatar'

declare global {
  interface Window {
    JournalTheme: { preference: string; current: string; set: (value: string) => boolean }
  }
}

function computeTogetherDays(anniversary: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anniversary)) return null
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const start = new Date(`${anniversary}T00:00:00`).getTime()
  if (Number.isNaN(start)) return null
  const days = Math.floor((midnight - start) / 86400000) + 1
  return days > 0 ? days : null
}

function SettingsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <section className="card settings-card settings-skeleton" role="status" aria-live="polite">
      <span className="sr-only">正在读取…</span>
      <div className="skeleton-block settings-skeleton-title" aria-hidden="true" />
      <div className="settings-skeleton-rows" aria-hidden="true">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className={`skeleton-block settings-skeleton-row${i === rows - 1 ? ' short' : ''}`} />
        ))}
      </div>
    </section>
  )
}

function SettingsErrorCard({ message }: { message: string }) {
  return (
    <section className="settings-card danger-zone settings-error-card" role="alert">
      <AlertTriangle className="icon" aria-hidden="true" />
      <div className="settings-error-copy">
        <strong>暂时无法读取配置</strong>
        <p>{message}</p>
      </div>
    </section>
  )
}

export function NotificationToggle({
  inMenu = false,
  compact = false,
}: { inMenu?: boolean; compact?: boolean } = {}) {
  const { notifications } = useApp()
  const state = useSyncExternalStore(notifications.subscribe, notifications.getState)
  const [error, setError] = useState('')
  if (inMenu) {
    return (
      <div className="browser-notify-slot">
        <button
          type="button"
          className="dropdown-item notification-toggle"
          disabled={state.busy}
          onClick={() => {
            setError('')
            void notifications.toggle().catch((error: Error) => setError(error.message))
          }}
        >
          <Bell className="icon" />
          <span>{state.label}</span>
        </button>
        {(error || state.error || state.help) && (
          <p className="notification-help browser-notify-help" role="status">
            {error || state.error || state.help}
          </p>
        )}
      </div>
    )
  }
  if (compact) {
    return (
      <div className="compact-notify-action">
        <button
          type="button"
          className="btn-outline btn-sm"
          disabled={state.busy}
          onClick={() => {
            setError('')
            void notifications.toggle().catch((error: Error) => setError(error.message))
          }}
        >
          {state.label}
        </button>
        {(error || state.error || state.help) && (
          <span className="compact-notify-hint" role="status">
            {error || state.error || state.help}
          </span>
        )}
      </div>
    )
  }
  return (
    <>
      <button
        type="button"
        className="btn-outline"
        disabled={state.busy}
        onClick={() => {
          setError('')
          void notifications.toggle().catch((error: Error) => setError(error.message))
        }}
      >
        {state.label}
      </button>
      <p className="storage-hint" role="status">
        {error || state.error || state.help}
      </p>
    </>
  )
}

export function Settings() {
  const { site } = useApp(),
    { section } = useParams(),
    location = useLocation()
  if (!site.user) return <Navigate to="/login" replace />
  const sections: Record<string, { title: string; description: string }> = {
    site: { title: '站点设置', description: '设置站点信息、访问权限与视频处理偏好。' },
    ai: { title: 'AI 设置', description: '为文字优化和配图配置接口与模型。' },
    storage: { title: '媒体存储', description: '管理图片、视频与实况图的存储位置。' },
    backup: { title: '备份与恢复', description: '设置数据库备份计划，或从备份恢复数据。' },
  }
  if (section && !sections[section]) return <Navigate to="/settings" replace />
  const current = sections[section || ''] || { title: '设置', description: '个人偏好与站点管理，都在这里。' }
  return (
    <SettingsPage
      key={location.pathname}
      title={current.title}
      description={current.description}
      backTo={section ? '/settings' : '/'}
      backLabel={section ? '设置' : '时间轴'}
    >
      {!section && (
        <div className="settings-groups">
          {/* 分组一：个人与偏好 */}
          <section className="settings-group-card">
            <div className="settings-group-title">个人与偏好</div>
            <div className="settings-profile-compact">
              <div className="profile-info-left">
                <Avatar name={site.user.name} url={site.user.avatarUrl} className="compact-avatar" />
                <div className="profile-text">
                  <strong className="profile-name">{site.user.name}</strong>
                  <span className="profile-username">@{site.user.username}</span>
                </div>
              </div>
              <Link className="btn-outline btn-sm" to="/settings/profile" state={{ returnTo: '/settings' }}>
                编辑资料
              </Link>
            </div>

            <div className="settings-divider" />

            <div className="settings-row">
              <span className="settings-row-label">外观</span>
              <Theme compact />
            </div>

            <div className="settings-divider" />

            <div className="settings-row">
              <div className="settings-row-label-group">
                <span className="settings-row-label">浏览器通知</span>
                <small className="settings-row-desc">评论与回复时提醒</small>
              </div>
              <NotificationToggle compact />
            </div>
          </section>

          {/* 分组二：系统管理功能导航 */}
          <section className="settings-group-card">
            <div className="settings-group-title">系统管理</div>
            <nav className="settings-links-compact" aria-label="系统管理">
              {[
                { path: 'site', label: '站点设置', desc: '站名、起始日与私密模式', icon: Globe },
                { path: 'ai', label: 'AI 设置', desc: '语言模型与图像生成配置', icon: Sparkles },
                { path: 'storage', label: '媒体存储', desc: '本地磁盘与 WebDAV 同步', icon: HardDrive },
                { path: 'backup', label: '备份与恢复', desc: '定时快照与数据库导入', icon: Database },
              ].map(({ path, label, desc, icon: Icon }) => (
                <Link className="settings-entry-compact" key={path} to={`/settings/${path}`}>
                  <div className={`entry-icon-box icon-${path}`}>
                    <Icon size={18} />
                  </div>
                  <div className="entry-copy">
                    <strong>{label}</strong>
                    <small>{desc}</small>
                  </div>
                  <ChevronRight size={16} className="entry-arrow" />
                </Link>
              ))}
            </nav>
          </section>
        </div>
      )}
      {section === 'site' && (
        <>
          <SiteForm />
          <VideoSettings />
        </>
      )}
      {section === 'ai' && (
        <>
          <ApiConfigCard path="/api/llm" title="AI 优化" thinking />
          <ApiConfigCard path="/api/image-jobs/config" title="AI 配图" />
        </>
      )}
      {section === 'storage' && (
        <>
          <Storage />
          <ResidualFiles />
        </>
      )}
      {section === 'backup' && <Backup />}
    </SettingsPage>
  )
}

function Theme({ compact = false }: { compact?: boolean } = {}) {
  const [value, setValue] = useState(window.JournalTheme.preference)
  const indicator = useRef<HTMLSpanElement>(null)
  const pointer = useRef(false)
  useLayoutEffect(() => {
    const node = indicator.current!
    animateElement(
      node,
      { transform: `translateX(${['system', 'light', 'dark'].indexOf(value) * 100}%)` },
      { duration: motionTiming.selection, immediate: !pointer.current },
    )
    pointer.current = false
    return () => disposeAnimations(node)
  }, [value])
  useEffect(() => {
    const sync = () => setValue(window.JournalTheme.preference)
    window.addEventListener('journal-theme-change', sync)
    return () => window.removeEventListener('journal-theme-change', sync)
  }, [])
  const optionsContent = (
    <div
      className="theme-options"
      role="radiogroup"
      aria-label="外观"
      onPointerDown={() => {
        pointer.current = true
      }}
      onKeyDown={() => {
        pointer.current = false
      }}
    >
      <span ref={indicator} className="theme-indicator" aria-hidden="true" />
      {[
        ['system', '跟随系统'],
        ['light', '浅色'],
        ['dark', '深色'],
      ].map(([id, label]) => (
        <label key={id} className="theme-option">
          <input
            type="radio"
            name="theme"
            value={id}
            checked={value === id}
            onChange={() => {
              window.JournalTheme.set(id)
              setValue(id)
            }}
          />
          {label}
        </label>
      ))}
    </div>
  )
  if (compact) return optionsContent
  return (
    <section className="card settings-card">
      <h2>外观</h2>
      {optionsContent}
    </section>
  )
}

function SiteForm() {
  const { site, refresh } = useApp()
  const { busy, message, ok, run } = useAsyncAction()
  const [anniversary, setAnniversary] = useState(site.anniversary || '')
  const days = computeTogetherDays(anniversary)
  return (
    <form
      className="settings-form-stack"
      onSubmit={(event) => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        void run(async () => {
          await json('/api/settings', 'PUT', {
            title: values.get('title'),
            anniversary: values.get('anniversary'),
            privateMode: values.has('privateMode'),
          })
          await refresh()
          return '已保存'
        })
      }}
    >
      <section className="card settings-card">
        <div className="settings-card-heading">
          <div>
            <h2>站点与纪念日</h2>
            <p>为你们的日常起个名字，设定一起出发的日子。</p>
          </div>
          {days !== null && (
            <span className="status-pill" data-tone="accent">
              已共同走过 {days} 天
            </span>
          )}
        </div>
        <div className="settings-field-grid">
          <label>
            站点名称
            <input name="title" defaultValue={site.title} required />
          </label>
          <label>
            起始日期
            <input
              name="anniversary"
              type="date"
              value={anniversary}
              onChange={(event) => setAnniversary(event.currentTarget.value)}
            />
          </label>
        </div>
      </section>

      <section className="card settings-card">
        <div className="settings-card-heading">
          <div>
            <h2>访问边界</h2>
            <p>控制未登录访客打开站点时能看到的内容范围。</p>
          </div>
        </div>
        <label className="settings-switch-row">
          <span className="settings-row-label-group">
            <span className="settings-row-label">私密模式</span>
            <small className="settings-row-desc">
              开启后默认对访客隐藏日常与相册，每篇动态仍可独立选择公开正文或图片。
            </small>
          </span>
          <input
            type="checkbox"
            className="switch-input"
            name="privateMode"
            defaultChecked={site.privateMode}
          />
        </label>
        <div className="settings-divider" />
        <div className="settings-actions settings-actions-bar">
          <div className="settings-status-slot">
            {message && (
              <span
                className="status-pill form-message"
                data-tone={ok ? 'success' : 'danger'}
                data-state={ok ? 'success' : 'error'}
                role={ok ? 'status' : 'alert'}
              >
                {message}
              </span>
            )}
          </div>
          <button className="btn" disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </section>
    </form>
  )
}

function VideoSettings() {
  const { data, error, loading } = useResource<{ enabled: boolean; available: boolean; error?: string }>(
    '/api/uploads/video/config',
  )
  const { busy, message, ok, run } = useAsyncAction()
  if (loading && !data) return <SettingsSkeleton rows={2} />
  if (error && !data) return <SettingsErrorCard message={error} />
  const displayError = error || data?.error || (!ok ? message : '')
  return (
    <section className="card settings-card">
      <div className="settings-card-heading">
        <div>
          <h2>视频处理</h2>
          <p>原件先就绪，压缩随后在后台进行。</p>
        </div>
        {busy && (
          <span className="status-pill" data-tone="warning" role="status">
            <span className="pulse-dot" data-tone="warning" aria-hidden="true" />
            保存中…
          </span>
        )}
      </div>
      {data && (
        <label className="settings-switch-row">
          <span className="settings-row-label-group">
            <span className="settings-row-label">后台自动压缩</span>
            <small className="settings-row-desc">
              原件就绪后即可发布，压缩在后台继续；对比中采用原文件会立即停止压缩。Live
              实况视频默认压缩，此开关仅影响后续普通视频上传。
            </small>
          </span>
          <input
            type="checkbox"
            className="switch-input"
            defaultChecked={data.enabled}
            onChange={(event) => {
              const input = event.currentTarget,
                value = input.checked
              input.disabled = true
              void run(async () => {
                try {
                  await json('/api/uploads/video/config', 'PUT', { enabled: value })
                  return '设置仅影响后续上传'
                } catch (error) {
                  input.checked = !value
                  throw error
                } finally {
                  input.disabled = false
                }
              })
            }}
          />
        </label>
      )}
      {(displayError || message) && (
        <div className="settings-inline-feedback">
          <span
            className="status-pill form-message"
            data-tone={displayError ? 'danger' : 'success'}
            data-state={displayError ? 'error' : 'success'}
            role={displayError ? 'alert' : 'status'}
          >
            {displayError || message}
          </span>
        </div>
      )}
    </section>
  )
}

interface StorageData {
  backend: string
  webdav: { url: string; username: string; folder: string; hasPassword: boolean }
}

function Storage() {
  const { data, error, loading } = useResource<StorageData>('/api/storage')
  if (loading) return <SettingsSkeleton rows={4} />
  if (error) return <SettingsErrorCard message={error} />
  return data ? <StorageForm initial={data} /> : null
}

function StorageForm({ initial }: { initial: StorageData }) {
  const { busy, message, ok, run } = useAsyncAction()
  const [backend, setBackend] = useState<'local' | 'webdav'>(
    initial.backend === 'webdav' ? 'webdav' : 'local',
  )
  const [url, setUrl] = useState(initial.webdav.url || '')
  const [username, setUsername] = useState(initial.webdav.username || '')
  const [folder, setFolder] = useState(initial.webdav.folder || '')
  const [password, setPassword] = useState('')
  const [hasPassword, setHasPassword] = useState(Boolean(initial.webdav.hasPassword))
  const [webdavExpanded, setWebdavExpanded] = useState(initial.backend === 'webdav')

  const showWebdavFields = backend === 'webdav' || webdavExpanded
  const hasSavedWebdav = Boolean(url.trim() || username.trim() || hasPassword)

  const handlePayload = () => ({
    backend,
    url,
    username,
    password,
    folder,
  })

  return (
    <form
      className="card settings-card"
      onSubmit={(event) => {
        event.preventDefault()
        const submittedPassword = password.trim()
        void run(async () => {
          await json('/api/storage', 'PUT', handlePayload())
          if (submittedPassword) {
            setHasPassword(true)
            setPassword('')
          }
          return backend === 'webdav' ? '已保存并切换为 WebDAV 存储' : '已保存，当前使用本地磁盘存储'
        })
      }}
    >
      <div className="settings-card-heading is-inline-meta">
        <div>
          <h2>图片与视频存储</h2>
          <p>新媒体使用所选位置，历史文件仍按原记录读取并按类型/年/月归档。</p>
        </div>
        <span className="status-pill" data-tone={backend === 'webdav' ? 'accent' : undefined}>
          {backend === 'webdav' ? 'WebDAV' : '本地磁盘'}
        </span>
      </div>

      <label>
        存储后端
        <select
          name="backend"
          value={backend}
          onChange={(event) => {
            const next = event.currentTarget.value === 'webdav' ? 'webdav' : 'local'
            setBackend(next)
            if (next === 'webdav') setWebdavExpanded(true)
          }}
        >
          <option value="local">本地</option>
          <option value="webdav">WebDAV</option>
        </select>
      </label>

      {backend === 'local' && (
        <div className="webdav-summary-bar">
          <div className="webdav-summary-copy">
            <strong>
              {hasSavedWebdav
                ? '本地磁盘存储中；已保存的 WebDAV 配置将原样保留供备份共用'
                : '本地磁盘存储中；如需远程备份或同步新媒体，可展开配置 WebDAV'}
            </strong>
            {hasSavedWebdav && (
              <span className="webdav-summary-meta">
                {[url.trim(), folder.trim() ? `目录：${folder.trim()}` : ''].filter(Boolean).join(' · ') ||
                  '已配置 WebDAV 凭据'}
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn-outline btn-sm webdav-expand-btn"
            aria-expanded={webdavExpanded}
            onClick={() => setWebdavExpanded((open) => !open)}
          >
            {webdavExpanded ? (
              <>
                <ChevronUp className="icon" aria-hidden="true" />
                <span>收起 WebDAV 配置</span>
              </>
            ) : (
              <>
                <ChevronDown className="icon" aria-hidden="true" />
                <span>展开编辑 WebDAV</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* 视觉折叠时保持字段受控挂载，确保 PUT /api/storage 不会将共用 WebDAV 配置覆写为空 */}
      <div className="webdav-fields-group" hidden={!showWebdavFields}>
        <div className="settings-field-grid">
          <label>
            WebDAV 地址
            <input
              name="url"
              value={url}
              onChange={(event) => setUrl(event.currentTarget.value)}
              placeholder="https://…/"
            />
          </label>
          <label>
            根目录
            <input
              name="folder"
              value={folder}
              onChange={(event) => setFolder(event.currentTarget.value)}
              placeholder="images"
            />
          </label>
          <label>
            用户名
            <input
              name="username"
              value={username}
              onChange={(event) => setUsername(event.currentTarget.value)}
            />
          </label>
          <label>
            <span className="field-label-row">
              <span>密码</span>
              {hasPassword && (
                <span className="status-pill" data-tone="success">
                  已保存 · 留空不修改
                </span>
              )}
            </span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
              placeholder={hasPassword ? '已保存，留空表示不修改' : '填写密码'}
            />
          </label>
        </div>
        <p className="webdav-test-note">
          「保存并测试连接」会先保存当前 WebDAV 连接参数再校验，但不会自动切换媒体存储后端。
        </p>
      </div>

      <div className="settings-actions settings-actions-bar">
        {showWebdavFields ? (
          <button
            type="button"
            className="btn-outline"
            disabled={busy}
            onClick={() => {
              const submittedPassword = password.trim()
              void run(async () => {
                try {
                  await json<{ message?: string }>('/api/storage/webdav/test', 'POST', handlePayload())
                  if (submittedPassword) {
                    setHasPassword(true)
                    setPassword('')
                  }
                  return backend === 'local'
                    ? '连接测试成功：WebDAV 连接参数已保存并校验通过（可供数据库备份共用）；当前媒体存储后端仍为本地磁盘，如需将新媒体同步至 WebDAV，请切换存储后端并点击「保存」。'
                    : '连接测试成功：WebDAV 连接参数已保存并校验通过；此测试不会自动切换媒体存储后端，请点击「保存」以正式启用 WebDAV 同步新媒体。'
                } catch (err) {
                  if (submittedPassword) {
                    setHasPassword(true)
                    setPassword('')
                  }
                  const reason = err instanceof Error ? err.message : String(err)
                  throw new Error(
                    `连接测试失败（${reason}）：你填写的 WebDAV 连接参数已先保存，但当前媒体存储后端未被切换，请核对后重试。`,
                    { cause: err },
                  )
                }
              })
            }}
          >
            保存并测试连接
          </button>
        ) : (
          <span className="settings-status-slot" />
        )}
        <button className="btn" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
      {message && (
        <p
          className={`form-message settings-feedback-banner${ok ? ' is-success' : ' is-error'}`}
          data-state={ok ? 'success' : 'error'}
          role={ok ? 'status' : 'alert'}
        >
          {message}
        </p>
      )}
    </form>
  )
}
