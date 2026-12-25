import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { json } from '../../lib/api'
import { errorMessage } from '../../lib/types'
import { useResource } from '../../lib/use-resource'

interface Config {
  mode: string
  shared: { baseUrl: string; model: string; hasApiKey: boolean }
  sharedModel: string
  custom: { baseUrl: string; model: string; hasApiKey: boolean }
  thinking?: string
}
type ConfigMode = 'shared' | 'custom'

export function ApiConfigCard({
  path,
  title,
  thinking = false,
}: {
  path: string
  title: string
  thinking?: boolean
}) {
  const { data, error, loading } = useResource<Config>(path)
  if (loading) {
    return (
      <section className="card settings-card settings-skeleton" role="status" aria-live="polite">
        <span className="sr-only">正在读取{title}…</span>
        <div className="skeleton-block settings-skeleton-title" aria-hidden="true" />
        <div className="settings-skeleton-rows" aria-hidden="true">
          <div className="skeleton-block settings-skeleton-row" />
          <div className="skeleton-block settings-skeleton-row" />
          <div className="skeleton-block settings-skeleton-row short" />
        </div>
      </section>
    )
  }
  if (error) {
    return (
      <section className="settings-card danger-zone settings-error-card" role="alert">
        <AlertTriangle className="icon" aria-hidden="true" />
        <div className="settings-error-copy">
          <strong>无法读取{title}配置</strong>
          <p>{error}</p>
        </div>
      </section>
    )
  }
  return data && <ConfigForm key={path} initial={data} path={path} title={title} thinking={thinking} />
}

function ConfigForm({
  initial,
  path,
  title,
  thinking,
}: {
  initial: Config
  path: string
  title: string
  thinking: boolean
}) {
  const form = useRef<HTMLFormElement>(null)
  const [mode, setMode] = useState<ConfigMode>(initial.mode === 'custom' ? 'custom' : 'shared')
  const [models, setModels] = useState<Record<ConfigMode, string[]>>({ shared: [], custom: [] })
  const [savedKey, setSavedKey] = useState<Record<ConfigMode, boolean>>({
    shared: Boolean(initial.shared.hasApiKey),
    custom: Boolean(initial.custom.hasApiKey),
  })
  const [messages, setMessages] = useState<Record<ConfigMode, string>>({ shared: '', custom: '' })
  const [messageOk, setMessageOk] = useState<Record<ConfigMode, boolean>>({ shared: false, custom: false })
  const [busy, setBusy] = useState(false)
  const sourceVersions = useRef({ shared: 0, custom: 0 })
  const changeSource = (kind: ConfigMode) => {
    ++sourceVersions.current[kind]
    setModels((current) => ({ ...current, [kind]: [] }))
    setMessages((current) => ({ ...current, [kind]: '' }))
  }
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    controller.current = new AbortController()
    return () => controller.current?.abort()
  }, [])
  const payload = () => {
    const values = new FormData(form.current!)
    const result: Record<string, unknown> =
      mode === 'shared'
        ? {
            mode,
            model: values.get('sharedModel'),
            sharedBaseUrl: values.get('sharedBaseUrl'),
            sharedApiKey: values.get('sharedApiKey'),
          }
        : {
            mode,
            model: values.get('customModel'),
            baseUrl: values.get('baseUrl'),
            apiKey: values.get('apiKey'),
          }
    if (thinking) result.thinking = values.get('thinking')
    return result
  }
  const action = async (kind: 'save' | 'models' | 'test') => {
    if (busy) return
    const current = controller.current!
    const requestedMode = mode
    const sourceVersion = sourceVersions.current[requestedMode]
    const submitted = payload()
    const keyName = requestedMode === 'shared' ? 'sharedApiKey' : 'apiKey'
    const submittedKey = String(submitted[keyName] || '').trim()
    const setMessage = (text: string, ok = true) => {
      setMessages((previous) => ({ ...previous, [requestedMode]: text }))
      setMessageOk((previous) => ({ ...previous, [requestedMode]: ok }))
    }
    setBusy(true)
    setMessage('')
    try {
      const result = await json<{ models?: string[]; message?: string; ok?: boolean }>(
        kind === 'save' ? path : `${path}/${kind}`,
        kind === 'save' ? 'PUT' : 'POST',
        submitted,
        current.signal,
      )
      if (current.signal.aborted) return
      if (kind === 'models') {
        if (sourceVersions.current[requestedMode] !== sourceVersion) return
        const names = [...new Set(result.models || [])]
        setModels((previous) => ({ ...previous, [requestedMode]: names }))
        setMessage(names.length ? `已获取 ${names.length} 个模型` : '接口未返回模型列表')
      } else if (kind === 'save') {
        const input = form.current!.elements.namedItem(keyName) as HTMLInputElement
        if (submittedKey) setSavedKey((previous) => ({ ...previous, [requestedMode]: true }))
        if (
          submittedKey &&
          sourceVersions.current[requestedMode] === sourceVersion &&
          input.value.trim() === submittedKey
        ) {
          input.value = ''
          input.placeholder = '已保存，留空表示不修改'
        }
        setMessage('已保存')
      } else
        setMessage(result.message || (result.ok === false ? '接口连接失败' : '连接成功'), result.ok !== false)
    } catch (error) {
      if (!current.signal.aborted) setMessage(errorMessage(error), false)
    } finally {
      if (!current.signal.aborted) setBusy(false)
    }
  }
  return (
    <form
      ref={form}
      className="card settings-card api-config-card"
      onSubmit={(event) => {
        event.preventDefault()
        void action('save')
      }}
    >
      <div className="settings-card-heading">
        <div>
          <h2>{title}</h2>
          <p>凭据仅存于服务器，留空表示沿用已保存密钥。</p>
        </div>
        <div className="api-source-selector" role="radiogroup" aria-label={`${title}配置来源`}>
          {(['shared', 'custom'] as const).map((value) => (
            <label className={`api-source-option${mode === value ? ' active' : ''}`} key={value}>
              <input
                type="radio"
                name={`${path}-mode`}
                value={value}
                checked={mode === value}
                onChange={() => setMode(value)}
              />
              <span>{value === 'shared' ? '使用共享 API' : '使用独立 API'}</span>
            </label>
          ))}
        </div>
      </div>

      {(['shared', 'custom'] as const).map((kind) => (
        <div className="api-source-fields" key={kind} hidden={mode !== kind} inert={mode !== kind}>
          <label>
            接口地址
            <input
              name={kind === 'shared' ? 'sharedBaseUrl' : 'baseUrl'}
              defaultValue={initial[kind].baseUrl}
              placeholder="https://…/v1"
              onInput={() => changeSource(kind)}
            />
          </label>
          <label>
            <span className="field-label-row">
              <span>API Key</span>
              {savedKey[kind] && (
                <span className="status-pill" data-tone="success">
                  已保存 · 留空不修改
                </span>
              )}
            </span>
            <input
              type="password"
              name={kind === 'shared' ? 'sharedApiKey' : 'apiKey'}
              autoComplete="new-password"
              placeholder={savedKey[kind] ? '已保存，留空表示不修改' : '填写 API Key'}
              onInput={() => changeSource(kind)}
            />
          </label>
          <div className="model-field-group">
            <label htmlFor={`${path}-${kind}-model`}>模型</label>
            <div className="model-input-row">
              <input
                id={`${path}-${kind}-model`}
                name={kind === 'shared' ? 'sharedModel' : 'customModel'}
                defaultValue={kind === 'shared' ? initial.sharedModel : initial.custom.model}
              />
              <button type="button" className="btn-tonal" disabled={busy} onClick={() => action('models')}>
                <RefreshCw className="icon" aria-hidden="true" />
                <span>自动获取模型</span>
              </button>
            </div>
            {!!models[kind].length && (
              <select
                aria-label={`选择${title}模型`}
                value=""
                onChange={(event) => {
                  const name = kind === 'shared' ? 'sharedModel' : 'customModel'
                  const input = form.current!.elements.namedItem(name) as HTMLInputElement
                  if (event.target.value) input.value = event.target.value
                }}
              >
                <option value="">选择获取到的模型（共 {models[kind].length} 个）</option>
                {models[kind].map((model) => (
                  <option key={model}>{model}</option>
                ))}
              </select>
            )}
          </div>
        </div>
      ))}

      {thinking && (
        <label>
          思考强度
          <select name="thinking" defaultValue={initial.thinking || ''}>
            <option value="">不指定（跟随模型默认）</option>
            <option value="middle">中</option>
            <option value="high">高</option>
            <option value="max">最高</option>
          </select>
        </label>
      )}

      <div className="settings-divider" />
      <div className="settings-actions settings-actions-bar">
        <button type="button" className="btn-outline" disabled={busy} onClick={() => action('test')}>
          测试连接
        </button>
        <div className="settings-actions-right">
          {messages[mode] && (
            <span
              className="status-pill form-message"
              data-tone={messageOk[mode] ? 'success' : 'danger'}
              data-state={messageOk[mode] ? 'success' : 'error'}
              role={messageOk[mode] ? 'status' : 'alert'}
            >
              {messages[mode]}
            </span>
          )}
          <button className="btn" disabled={busy}>
            保存
          </button>
        </div>
      </div>
    </form>
  )
}
