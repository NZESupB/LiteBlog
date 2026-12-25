import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '../lib/api'
import type { Post, Site } from '../lib/types'
import { errorMessage } from '../lib/types'
import { createBrowserNotifications } from '../native/browser-notifications.js'

type ComposerRequest = { post: Post | null; origin: HTMLElement | null }
interface AppState {
  site: Site
  refresh: () => Promise<void>
  revision: number
  changed: () => void
  compose: (post?: Post | null, origin?: HTMLElement | null) => void
  closeComposer: () => void
  toast: (message: string) => void
  notifications: ReturnType<typeof createBrowserNotifications>
}
// 当前展开菜单的动态 ID 放在外部 store：每张卡片只订阅“自己是否展开”，
// 切换菜单时只有前后两张卡片重渲染，而不是整条时间轴。
function createPostMenuStore() {
  let current: number | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next: SetStateAction<number | null>) {
      const value = typeof next === 'function' ? next(current) : next
      if (value === current) return
      current = value
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
type PostMenuStore = ReturnType<typeof createPostMenuStore>
const AppContext = createContext<AppState | null>(null)
const PostMenuContext = createContext<PostMenuStore | null>(null)
// 写作请求单独成一个 context：打开写作面板时只重渲染挂载它的宿主，
// 时间轴与全部卡片不在容器变形的首帧里跟着重渲染。
const ComposerContext = createContext<ComposerRequest | null>(null)
export const useApp = () => {
  const value = useContext(AppContext)
  if (!value) throw new Error('应用尚未初始化')
  return value
}
export const usePostMenu = (postId: number) => {
  const store = useContext(PostMenuContext)
  if (!store) throw new Error('应用尚未初始化')
  const menu = useSyncExternalStore(
    store.subscribe,
    () => store.get() === postId,
    () => false,
  )
  return { menu, setPostMenuId: store.set }
}
export const useComposerRequest = () => useContext(ComposerContext)

export function AppProviders({ children }: { children: ReactNode }) {
  const [site, setSite] = useState<Site | null>(null)
  const siteRef = useRef<Site | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [composer, setComposer] = useState<ComposerRequest | null>(null)
  const [postMenu] = useState(createPostMenuStore)
  const [message, setMessage] = useState('')
  const [notifications] = useState(() =>
    createBrowserNotifications({
      api,
      getRegistration: () => ('serviceWorker' in navigator ? navigator.serviceWorker.ready : null),
      getUser: () => siteRef.current?.user,
    }),
  )
  const refresh = useCallback(async () => {
    const next = await api<Site>('/api/site')
    siteRef.current = next
    setSite(next)
  }, [])
  const changed = useCallback(() => setRevision((n) => n + 1), [])
  const closeComposer = useCallback(() => setComposer(null), [])
  const compose = useCallback((post: Post | null = null, origin: HTMLElement | null = null) => {
    if (!siteRef.current?.user) {
      location.hash = '#/login'
      return
    }
    const source = origin || (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setComposer((current) => current || { post, origin: source })
  }, [])
  const value = useMemo<AppState>(
    () => ({
      site: site!,
      refresh,
      revision,
      changed,
      compose,
      closeComposer,
      toast: setMessage,
      notifications,
    }),
    [site, refresh, revision, changed, compose, closeComposer, notifications],
  )
  useEffect(() => {
    const controller = new AbortController()
    api<Site>('/api/site', { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) {
          siteRef.current = next
          setSite(next)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(errorMessage(error))
      })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!site) return
    document.title = site.title
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', site.title)
  }, [site])
  useEffect(() => notifications.start(), [notifications])
  const userId = site?.user?.id
  useEffect(() => postMenu.set(null), [postMenu, userId])
  useEffect(() => {
    if (userId) void notifications.autoEnable().catch(() => {})
  }, [notifications, userId])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 5000)
    return () => clearTimeout(timer)
  }, [message])
  if (!site) {
    if (error) {
      return (
        <main className="container" data-track="reading">
          <section className="error-fallback-card">
            <span className="error-fallback-icon" aria-hidden="true">
              <AlertTriangle className="icon" />
            </span>
            <h1>页面暂时无法打开</h1>
            <p className="error-fallback-message" role="alert">
              {error}
            </p>
            <p className="error-fallback-note">未发布草稿仍保存在此浏览器。</p>
            <div className="error-fallback-actions">
              <button type="button" className="btn" onClick={() => location.reload()}>
                重新加载
              </button>
            </div>
          </section>
        </main>
      )
    }
    return (
      <main className="container" data-track="reading">
        <div className="boot-shell" role="status" aria-live="polite">
          <div className="skeleton-block boot-title-skeleton" aria-hidden="true" />
          <div className="boot-lines" aria-hidden="true">
            <div className="skeleton-block boot-line" />
            <div className="skeleton-block boot-line" />
            <div className="skeleton-block boot-line short" />
          </div>
          <div className="boot-status">
            <span className="pulse-dot" aria-hidden="true" />
            <span>正在打开日常…</span>
          </div>
        </div>
      </main>
    )
  }
  const isErrorToast = /失败|错误|无法/.test(message)
  return (
    <AppContext.Provider value={value}>
      <PostMenuContext.Provider value={postMenu}>
        <ComposerContext.Provider value={composer}>
          {children}
          {message && (
            <div className="toast" data-tone={isErrorToast ? 'danger' : undefined} role="status">
              <span className="toast-message">{message}</span>
              <button
                type="button"
                className="toast-close"
                onClick={() => setMessage('')}
                aria-label="关闭提示"
              >
                ×
              </button>
            </div>
          )}
        </ComposerContext.Provider>
      </PostMenuContext.Provider>
    </AppContext.Provider>
  )
}
