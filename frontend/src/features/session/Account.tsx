import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { AlertCircle, ChevronRight } from 'lucide-react'
import { useApp } from '../../app/AppProviders'
import { api, json } from '../../lib/api'
import { errorMessage } from '../../lib/types'
import { openAvatarCropper } from '../../native/ui/avatar-cropper.js'
import { createViewScope } from '../../native/views/scope.js'
import { SettingsPage } from '../../components/layout/SettingsPage'
import { Avatar } from '../../components/Avatar'

function computeTogetherDays(anniversary: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anniversary)) return null
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const start = new Date(`${anniversary}T00:00:00`).getTime()
  if (Number.isNaN(start)) return null
  const days = Math.floor((midnight - start) / 86400000) + 1
  return days > 0 ? days : null
}

export function Login() {
  const { site, refresh, changed } = useApp(),
    navigate = useNavigate()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  if (site.user) return <Navigate to="/" replace />
  const days = computeTogetherDays(site.anniversary)
  return (
    <div className="login-page">
      <section className="auth-card" aria-label="登录">
        <div className="auth-cover">
          <img src="/images/journal-cover.jpg" alt="" />
          <div className="auth-cover-scrim" aria-hidden="true" />
          <div className="auth-cover-copy">
            <span className="auth-cover-brand">{site.title}</span>
            <p className="auth-cover-meta">{days ? `已共同走过第 ${days} 天 · ` : ''}记录日常 · 珍藏光影</p>
          </div>
        </div>
        <div className="auth-form-panel">
          <p className="eyebrow">WELCOME HOME</p>
          <h1>欢迎回来</h1>
          <p className="auth-subtitle">登录以记录与回看属于你们的每一天。</p>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              if (busy) return
              const values = new FormData(event.currentTarget)
              setBusy(true)
              setError('')
              try {
                await json('/api/login', 'POST', Object.fromEntries(values))
                await refresh()
                changed()
                navigate('/', { replace: true })
              } catch (error) {
                setError(errorMessage(error))
              } finally {
                setBusy(false)
              }
            }}
          >
            <label>
              登录账号
              <input name="username" autoComplete="username" required />
            </label>
            <label>
              密码
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            {error && (
              <p role="alert" className="form-error auth-error-box">
                <AlertCircle className="icon" aria-hidden="true" />
                <span>{error}</span>
              </p>
            )}
            <button className="btn auth-submit" disabled={busy}>
              {busy ? '登录中…' : '登录'}
            </button>
          </form>
        </div>
      </section>
    </div>
  )
}

export function Account() {
  const { site, refresh, toast } = useApp(),
    location = useLocation()
  const [messages, setMessages] = useState<Record<string, { text: string; ok: boolean }>>({}),
    [busy, setBusy] = useState(''),
    [avatarBusy, setAvatarBusy] = useState(false)
  const scope = useRef<ReturnType<typeof createViewScope> | null>(null)
  const avatarInput = useRef<HTMLInputElement>(null)
  const avatarButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    scope.current = createViewScope()
    return () => scope.current?.dispose()
  }, [])
  if (!site.user) return <Navigate to="/login" replace />
  const user = site.user
  const settings = location.pathname === '/settings/profile'
  const backTo =
    location.state?.returnTo === '/settings' || location.state?.returnTo === '/'
      ? location.state.returnTo
      : settings
        ? '/settings'
        : '/'
  const submit = async (event: FormEvent<HTMLFormElement>, path: string) => {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    setBusy(path)
    setMessages((previous) => ({ ...previous, [path]: { text: '', ok: false } }))
    try {
      await json(path, 'POST', Object.fromEntries(new FormData(form)))
      if (path === '/api/profile') await refresh()
      else form.reset()
      setMessages((previous) => ({
        ...previous,
        [path]: { text: path === '/api/profile' ? '资料已保存' : '密码已修改', ok: true },
      }))
    } catch (error) {
      setMessages((previous) => ({ ...previous, [path]: { text: errorMessage(error), ok: false } }))
    } finally {
      setBusy('')
    }
  }
  return (
    <SettingsPage
      account
      title="账号设置"
      description="管理头像、个人资料与登录密码。"
      backTo={backTo}
      backLabel={backTo === '/settings' ? '设置' : '时间轴'}
    >
      <section className="card settings-card">
        <div className="settings-card-heading">
          <div>
            <h2>头像</h2>
            <p>选择一张照片，裁剪后作为你的头像。</p>
          </div>
        </div>
        <div className="account-avatar-row">
          <Avatar name={user.name} url={user.avatarUrl} className="account-avatar-preview" />
          <div className="account-avatar-actions">
            <div className="account-avatar-buttons">
              <button
                ref={avatarButton}
                className="btn-tonal"
                type="button"
                disabled={avatarBusy}
                onClick={() => avatarInput.current?.click()}
              >
                {avatarBusy ? '处理中…' : '更换头像'}
              </button>
              {user.avatarUrl && (
                <button
                  type="button"
                  disabled={avatarBusy}
                  className="btn-ghost account-avatar-remove"
                  onClick={async () => {
                    if (avatarBusy) return
                    setAvatarBusy(true)
                    try {
                      await api('/api/profile/avatar', { method: 'DELETE' })
                      await refresh()
                      avatarButton.current?.focus({ preventScroll: true })
                      toast('头像已移除')
                    } catch (error) {
                      toast(errorMessage(error))
                    } finally {
                      setAvatarBusy(false)
                    }
                  }}
                >
                  移除头像
                </button>
              )}
            </div>
            <span className="account-avatar-hint">支持常见图片格式，裁切为正方形展示。</span>
          </div>
          <input
            ref={avatarInput}
            aria-label="头像文件"
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (!file) return
              avatarButton.current?.focus({ preventScroll: true })
              openAvatarCropper(
                file,
                async (blob: Blob) => {
                  setAvatarBusy(true)
                  try {
                    const form = new FormData()
                    form.append('avatar', blob, 'avatar.jpg')
                    await api('/api/profile/avatar', { method: 'POST', body: form })
                    await refresh()
                    toast('头像已更新')
                    return true
                  } finally {
                    setAvatarBusy(false)
                  }
                },
                () => {},
                scope.current,
              )
            }}
          />
        </div>
      </section>
      <form className="card settings-card" onSubmit={(event) => submit(event, '/api/profile')}>
        <div className="settings-card-heading">
          <div>
            <h2>个人资料</h2>
            <p>登录账号用于登录，显示名称会出现在日常与评论中。</p>
          </div>
        </div>
        <div className="settings-field-grid">
          <label>
            登录账号
            <input name="username" defaultValue={user.username} maxLength={24} required />
          </label>
          <label>
            显示名称
            <input name="displayName" defaultValue={user.displayName || user.name} maxLength={24} required />
          </label>
        </div>
        <div className="settings-actions settings-actions-bar">
          <div className="settings-status-slot">
            {messages['/api/profile']?.text && (
              <span
                className="status-pill form-message"
                data-tone={messages['/api/profile'].ok ? 'success' : 'danger'}
                data-state={messages['/api/profile'].ok ? 'success' : 'error'}
                role={messages['/api/profile'].ok ? 'status' : 'alert'}
              >
                {messages['/api/profile'].text}
              </span>
            )}
          </div>
          <button className="btn" disabled={Boolean(busy)}>
            {busy === '/api/profile' ? '保存中…' : '保存资料'}
          </button>
        </div>
      </form>
      <form className="card settings-card" onSubmit={(event) => submit(event, '/api/password')}>
        <div className="settings-card-heading">
          <div>
            <h2>修改密码</h2>
            <p>新密码至少 6 位，请使用与其他网站不同的密码。</p>
          </div>
        </div>
        <div className="settings-field-grid">
          <label>
            原密码
            <input name="oldPassword" type="password" autoComplete="current-password" required />
          </label>
          <label>
            新密码
            <input name="newPassword" type="password" autoComplete="new-password" minLength={6} required />
          </label>
        </div>
        <div className="settings-actions settings-actions-bar">
          <div className="settings-status-slot">
            {messages['/api/password']?.text && (
              <span
                className="status-pill form-message"
                data-tone={messages['/api/password'].ok ? 'success' : 'danger'}
                data-state={messages['/api/password'].ok ? 'success' : 'error'}
                role={messages['/api/password'].ok ? 'status' : 'alert'}
              >
                {messages['/api/password'].text}
              </span>
            )}
          </div>
          <button className="btn" disabled={Boolean(busy)}>
            {busy === '/api/password' ? '修改中…' : '修改密码'}
          </button>
        </div>
      </form>
      {!settings && (
        <Link className="account-settings-link" to="/settings">
          <span>管理站点设置</span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}
    </SettingsPage>
  )
}
