import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, CheckCircle2 } from 'lucide-react'
import { api, json } from '../../lib/api'
import { useAsyncAction } from '../../lib/use-async-action'
import { errorMessage } from '../../lib/types'
import { createDraftStorage } from '../../native/features/composer/draft-storage.js'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { TimePicker } from '../../components/ui/TimePicker'
import { InfoHint } from '../../components/ui/InfoHint'

interface BackupStatus {
  enabled: boolean
  time: string
  webdavReady: boolean
  folder?: string
  state: string
  nextRunAt: string | null
  maxImportBytes: number
  lastResult: {
    ok: boolean
    error?: string
    filename?: string
    finishedAt?: string
    size?: number
  } | null
}

export function Backup() {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [restoreMessage, setRestoreMessage] = useState('')
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [confirmingRestore, setConfirmingRestore] = useState<{ formData: FormData; filename: string } | null>(
    null,
  )
  const restoreSubmitRef = useRef<HTMLButtonElement>(null)
  const config = useAsyncAction()
  const busy = config.busy || restoreBusy
  const configFail = config.fail

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const result = await api<BackupStatus>('/api/backups', { signal: controller.signal })
        if (!controller.signal.aborted) setStatus(result)
      } catch (error) {
        if (!controller.signal.aborted) configFail(errorMessage(error))
      }
      if (!controller.signal.aborted) {
        timer = setTimeout(poll, 5000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [configFail])

  const handleSaveConfig = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    void config.run(async () => {
      const next = await json<BackupStatus>('/api/backups/config', 'PUT', {
        enabled: values.has('enabled'),
        time: values.get('time'),
      })
      setStatus(next)
      return '定时设置已保存'
    })
  }

  const handleBackupNow = () => {
    if (!status || status.state !== 'idle') return
    void config.run(async () => {
      const next = await json<BackupStatus>('/api/backups', 'POST')
      setStatus(next)
      return '备份已开始，可以离开此页面；结果会保存在服务中。'
    })
  }

  const handleRestore = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const file = values.get('file') as File
    if (!file?.size || busy || !status || status.state !== 'idle') return
    if (file.size > status.maxImportBytes) {
      setRestoreMessage('文件超过导入大小上限')
      return
    }
    if (String(values.get('confirm') || '').trim() !== '恢复') {
      setRestoreMessage('请输入「恢复」二字以确认')
      return
    }
    setRestoreMessage('')
    values.set('confirm', 'true')
    setConfirmingRestore({ formData: values, filename: file.name || 'backup.db' })
  }

  const executeRestore = async (formData: FormData) => {
    setRestoreBusy(true)
    setRestoreMessage('')
    try {
      await api('/api/backups/restore', { method: 'POST', body: formData })
      try {
        for (const key of Object.keys(localStorage))
          if (
            key.startsWith(`compose-draft:${location.origin}:`) ||
            key.startsWith(`compose-draft-id:${location.origin}:`)
          )
            localStorage.removeItem(key)
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith('compose-draft:')) sessionStorage.removeItem(key)
        const storage = createDraftStorage(() => null)
        const db = await storage.draftFileDb()
        if (db)
          await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction('files', 'readwrite')
            transaction.objectStore('files').clear()
            transaction.oncomplete = () => resolve()
            transaction.onerror = () => reject(transaction.error)
          })
      } catch (error) {
        alert(`数据库已恢复，但浏览器草稿清理失败：${errorMessage(error)}。请在重新写作前丢弃旧草稿。`)
      }
      location.hash = '#/login'
      location.reload()
    } catch (error) {
      const msg = errorMessage(error)
      setRestoreMessage(msg)
      setRestoreBusy(false)
      throw error
    }
  }

  const formatSize = (bytes: number) => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)}MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)}KB`
    return `${bytes}B`
  }

  const isRunning = busy || (status && status.state !== 'idle')
  const stateText = busy
    ? '正在提交…'
    : status?.state === 'backing-up'
      ? '正在生成快照并上传…'
      : status?.state === 'restoring'
        ? '正在恢复…'
        : '就绪'

  return (
    <div className="backup-settings">
      {/* 区块一：数据库备份（安全运维区） */}
      <section className="card settings-card">
        <div className="settings-card-heading is-inline-meta">
          <div>
            <h2>数据库备份</h2>
            <p>备份到图片存储共用的 WebDAV 目录，仅保留最新一份。</p>
          </div>
          <InfoHint label="备份计划">
            <ul className="info-hint-list">
              <li>服务运行时才执行自动备份。</li>
              <li>重新启动后会补执行当天错过的备份。</li>
              <li>当天手动备份成功后，不再重复自动备份。</li>
              <li>尚未配置 WebDAV 时，仍可使用下方导入恢复。</li>
            </ul>
          </InfoHint>
        </div>

        <p
          className={`backup-connection storage-status${status?.webdavReady ? ' is-ready' : status ? ' is-missing' : ''}`}
          role="status"
        >
          {status ? (
            status.webdavReady ? (
              <>
                <CheckCircle2 className="icon" aria-hidden="true" />
                <span>
                  共用 WebDAV 目录：<strong>{status.folder || '/'}</strong>
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="icon" aria-hidden="true" />
                <span>尚未配置完整的 WebDAV。请先到媒体存储设置连接；导入恢复仍可使用。</span>
              </>
            )
          ) : (
            '正在读取备份状态…'
          )}
        </p>

        {!status && (
          <div className="settings-skeleton-rows" aria-hidden="true">
            <div className="skeleton-block settings-skeleton-row" />
            <div className="skeleton-block settings-skeleton-row short" />
          </div>
        )}

        {status && (
          <>
            <dl className="backup-metrics" aria-live="polite">
              <div className="backup-metric-cell">
                <dt>当前状态</dt>
                <dd className="backup-state">
                  <span
                    className="pulse-dot"
                    data-tone={isRunning ? 'warning' : 'success'}
                    aria-hidden="true"
                  />
                  <span>{stateText}</span>
                </dd>
              </div>
              <div className="backup-metric-cell">
                <dt>下次自动备份</dt>
                <dd className="backup-next">
                  {status.nextRunAt
                    ? new Date(status.nextRunAt).toLocaleString('zh-CN', {
                        timeZone: 'Asia/Shanghai',
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : status.enabled
                      ? '等待配置 WebDAV'
                      : '已关闭'}
                </dd>
              </div>
              <div className="backup-metric-cell">
                <dt>上次备份</dt>
                <dd className="backup-last">
                  {status.lastResult ? (
                    <span className="status-pill" data-tone={status.lastResult.ok ? 'success' : 'danger'}>
                      {status.lastResult.ok ? '成功' : '失败'}
                    </span>
                  ) : (
                    '暂无记录'
                  )}
                  {status.lastResult?.filename && (
                    <span className="backup-last-detail">{status.lastResult.filename}</span>
                  )}
                  {status.lastResult?.error && (
                    <span className="backup-last-detail is-error">{status.lastResult.error}</span>
                  )}
                </dd>
              </div>
            </dl>

            <div className="settings-divider" />

            <form className="backup-config" onSubmit={handleSaveConfig}>
              <fieldset className="backup-fields" disabled={busy || status.state !== 'idle'}>
                <label className="settings-switch-row backup-toggle-row">
                  <span className="settings-row-label-group">
                    <span className="settings-row-label">每天自动备份</span>
                    <small className="settings-row-desc">关闭后仍可随时手动备份</small>
                  </span>
                  <input
                    type="checkbox"
                    className="switch-input"
                    name="enabled"
                    defaultChecked={status.enabled}
                  />
                </label>
                <div className="backup-row-divider" aria-hidden="true" />
                <div className="settings-row backup-time-row">
                  <div className="settings-row-label-group">
                    <label className="backup-time-label" htmlFor="backup-time">
                      备份时间
                    </label>
                    <small className="settings-row-desc">北京时间</small>
                  </div>
                  <TimePicker
                    id="backup-time"
                    name="time"
                    defaultValue={status.time}
                    required
                    ariaLabel="北京时间"
                  />
                </div>
                <div className="settings-actions settings-actions-bar">
                  <button
                    type="button"
                    className="btn-tonal backup-now"
                    disabled={busy || !status.webdavReady || status.state !== 'idle'}
                    onClick={handleBackupNow}
                  >
                    立即备份
                  </button>
                  <button className="btn" type="submit" disabled={busy || status.state !== 'idle'}>
                    保存备份计划
                  </button>
                </div>
              </fieldset>
            </form>
          </>
        )}
        {config.message && (
          <p
            className={`form-message backup-message settings-feedback-banner${config.ok ? ' is-success' : ' is-error'}`}
            data-state={config.ok ? 'success' : 'error'}
            role={config.ok ? 'status' : 'alert'}
          >
            {config.message}
          </p>
        )}
      </section>

      {/* 区块二：导入数据库恢复（高危隔离区） */}
      <section className="settings-card danger-zone backup-danger-zone">
        <div className="settings-card-heading is-inline-meta">
          <div>
            <div className="danger-heading-row">
              <h2>导入数据库恢复</h2>
              <span className="status-pill" data-tone="danger">
                不可撤销
              </span>
            </div>
            <p>选择本站备份的 .db 文件，整体替换当前数据库。</p>
          </div>
          <InfoHint label="恢复影响">
            <ul className="info-hint-list">
              <li>账号、密码、动态、评论、草稿、任务记录、通知订阅、站点设置和个人设置均以导入文件为准。</li>
              <li>恢复完成后，所有成员都需要重新登录。</li>
              <li>图片、视频和头像不包含在 .db 中；现有媒体文件保留原位，缺失文件需另行补回。</li>
              <li>恢复前会在服务的数据目录内保留当前数据库副本。</li>
              <li>正在上传、处理视频或生成配图时，请先完成或取消任务。</li>
            </ul>
          </InfoHint>
        </div>
        <form className="backup-restore" onSubmit={handleRestore}>
          <fieldset className="backup-restore-fields" disabled={busy || !status || status.state !== 'idle'}>
            <div className="restore-step">
              <span className="restore-step-num" aria-hidden="true">
                1
              </span>
              <label>
                <span className="field-label-row">
                  <span>数据库文件</span>
                  {!!status?.maxImportBytes && (
                    <span className="status-pill">上限 {formatSize(status.maxImportBytes)}</span>
                  )}
                </span>
                <input
                  type="file"
                  name="file"
                  accept=".db"
                  required
                  disabled={busy || !status || status.state !== 'idle'}
                />
              </label>
            </div>
            <div className="restore-step">
              <span className="restore-step-num" aria-hidden="true">
                2
              </span>
              <label>
                确认操作
                <input name="confirm" required autoComplete="off" placeholder="输入「恢复」以确认" />
              </label>
            </div>
            <div className="restore-step restore-step-action">
              <span className="restore-step-num is-danger" aria-hidden="true">
                3
              </span>
              <button
                ref={restoreSubmitRef}
                type="submit"
                className="btn backup-restore-button"
                disabled={busy || !status || status.state !== 'idle'}
              >
                确认并恢复数据库
              </button>
            </div>
          </fieldset>
        </form>
        {restoreMessage && (
          <p
            className="form-message restore-message settings-feedback-banner is-error"
            data-state="error"
            role="alert"
          >
            {restoreMessage}
          </p>
        )}
      </section>

      {confirmingRestore && (
        <ConfirmDialog
          title="确定整体恢复数据库？"
          description={`将使用「${confirmingRestore.filename}」替换当前数据库。当前账号、密码、动态、评论和设置都将被覆盖。`}
          detail={
            <ul className="confirm-detail-list">
              <li>恢复前会在服务端数据目录保留当前数据库副本。</li>
              <li>完成后会清理此浏览器内未发布的本地旧草稿。</li>
              <li>所有成员需要重新登录以继续使用。</li>
            </ul>
          }
          confirmLabel="确认并恢复"
          cancelLabel="取消"
          busyLabel="正在恢复…"
          tone="danger"
          onConfirm={() => executeRestore(confirmingRestore.formData)}
          onClose={(confirmed) => {
            setConfirmingRestore(null)
            if (!confirmed) {
              requestAnimationFrame(() => restoreSubmitRef.current?.focus({ preventScroll: true }))
            }
          }}
        />
      )}
    </div>
  )
}
