import { useRef, useState } from 'react'
import { CheckCircle2, Search } from 'lucide-react'
import { api, json } from '../../lib/api'
import { useAsyncAction } from '../../lib/use-async-action'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { InfoHint } from '../../components/ui/InfoHint'
import { formatBytes } from '../../native/utils.js'
import { errorMessage } from '../../lib/types'

interface ResidualItem {
  id: string
  source: 'video-job' | 'image-job' | 'draft-pending' | 'temp' | 'orphan-file'
  evidence: 'recorded' | 'unrecorded'
  backend: 'local' | 'webdav'
  filename: string
  location: string
  size: number | null
  modifiedAt: number | null
  owner: string
  reason: string
}
interface ScanResult {
  items: ResidualItem[]
  total: number
  totalBytes: number
  warnings: string[]
}
interface DeleteResult {
  deleted: number
  failed: { id: string; filename: string; error: string }[]
  stale: number
  freedBytes: number
}

function summarize(result: DeleteResult) {
  const parts = [`已删除 ${result.deleted} 个文件，释放 ${formatBytes(result.freedBytes)}。`]
  if (result.stale) parts.push(`${result.stale} 个文件状态已变化，未处理。`)
  if (result.failed.length)
    parts.push(
      `${result.failed.length} 个删除失败：${result.failed[0].filename}（${result.failed[0].error}）。`,
    )
  return parts.join('')
}

export function ResidualFiles() {
  const [scan, setScan] = useState<ScanResult | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const { busy, message, ok, run } = useAsyncAction()
  const scanButton = useRef<HTMLButtonElement>(null)
  const outcome = useRef<DeleteResult | null>(null)

  async function refresh() {
    const result = await api<ScanResult>('/api/storage/residuals')
    setScan(result)
    // 有记录证明的默认勾选；无记录的文件需要用户逐个判断。
    setSelected(new Set(result.items.filter((item) => item.evidence === 'recorded').map((item) => item.id)))
    return result
  }
  const toggle = (id: string, checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  const items = scan?.items || []
  const chosen = items.filter((item) => selected.has(item.id))
  const chosenBytes = chosen.reduce((sum, item) => sum + (item.size || 0), 0)
  const unrecordedChosen = chosen.filter((item) => item.evidence === 'unrecorded').length
  const groups = [
    { title: '已确认的遗留文件', list: items.filter((item) => item.evidence === 'recorded') },
    { title: '无关联记录（请逐个确认）', list: items.filter((item) => item.evidence === 'unrecorded') },
  ].filter((group) => group.list.length)

  return (
    <section className="card settings-card residual-card">
      <div className="settings-card-heading residual-card-heading">
        <div>
          <div className="residual-title-row">
            <h2>残留文件清理</h2>
            <InfoHint label="匹配规则">
              按记录匹配已取消的视频和配图任务、已结束草稿的待引用文件、已取消任务的视频暂存；再扫描本地
              uploads 目录中没有任何记录且超过 24
              小时的媒体文件。被动态引用、属于进行中任务或未结束草稿的文件不会列出。WebDAV
              只按记录匹配，不遍历目录。
            </InfoHint>
          </div>
          <p>找出已取消项目留下的文件，确认后再删除。</p>
        </div>
        <button
          ref={scanButton}
          type="button"
          className="btn-tonal residual-scan-btn"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await refresh()
            })
          }
        >
          <Search className="icon" aria-hidden="true" />
          <span>{busy ? '正在扫描…' : scan ? '重新扫描' : '扫描残留文件'}</span>
        </button>
      </div>

      {scan && !items.length && !scan.warnings.length && (
        <div className="residual-empty" role="status">
          <span className="status-pill" data-tone="success">
            <CheckCircle2 className="icon" aria-hidden="true" />
            <span>未发现残留文件</span>
          </span>
          <p>当前已扫描范围内没有需要清理的遗留文件。</p>
        </div>
      )}
      {scan?.warnings.map((warning) => (
        <p
          key={warning}
          className="form-message settings-feedback-banner is-warning"
          data-state="warning"
          role="status"
        >
          {warning}
        </p>
      ))}
      {groups.map((group) => (
        <fieldset key={group.title} className="residual-group">
          <legend>
            {group.title}（{group.list.length}）
          </legend>
          <ul className="residual-list">
            {group.list.map((item) => (
              <li key={item.id} className="residual-row-card">
                <label className="row residual-item">
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    disabled={busy}
                    onChange={(event) => toggle(item.id, event.currentTarget.checked)}
                  />
                  <span className="residual-body">
                    <span className="residual-primary">
                      <span className="residual-filename">{item.filename}</span>
                      <span className="status-pill">{item.reason}</span>
                    </span>
                    <span className="residual-meta">
                      {[
                        item.backend === 'webdav' ? 'WebDAV' : '本地',
                        item.size === null ? '' : formatBytes(item.size),
                        item.modifiedAt ? new Date(item.modifiedAt).toLocaleString('zh-CN') : '',
                        item.owner,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </label>
                <details className="residual-path-details">
                  <summary>查看完整路径</summary>
                  <code className="residual-path">{item.location}</code>
                </details>
              </li>
            ))}
          </ul>
        </fieldset>
      ))}
      {scan && scan.total > items.length && (
        <p className="storage-hint">
          共 {scan.total} 个，这里列出前 {items.length} 个；删除后重新扫描可继续处理。
        </p>
      )}
      {items.length > 0 && (
        <div className="settings-actions settings-actions-bar residual-footer">
          <span className="residual-summary">
            已选 <strong>{chosen.length}</strong> 项 · {formatBytes(chosenBytes)}
          </span>
          <button
            type="button"
            className="btn confirm-destructive"
            disabled={busy || !chosen.length}
            onClick={(event) => {
              event.currentTarget.focus()
              setConfirming(true)
            }}
          >
            删除所选（{chosen.length}）
          </button>
        </div>
      )}
      {message && (
        <p
          className={`form-message settings-feedback-banner${ok ? ' is-success' : ' is-error'}`}
          data-state={ok ? 'success' : 'error'}
          role={ok ? 'status' : 'alert'}
        >
          {message}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title={`永久删除 ${chosen.length} 个文件？`}
          description={`将释放约 ${formatBytes(chosenBytes)}，删除后无法恢复。${
            unrecordedChosen ? `其中 ${unrecordedChosen} 个没有关联记录，请确认不再需要。` : ''
          }`}
          confirmLabel="删除文件"
          cancelLabel="取消"
          busyLabel="正在删除…"
          onConfirm={async () => {
            outcome.current = await json<DeleteResult>('/api/storage/residuals/delete', 'POST', {
              ids: chosen.map((item) => item.id),
            })
          }}
          onClose={(confirmed) => {
            setConfirming(false)
            if (!confirmed) return
            void run(async () => {
              const result = outcome.current!
              try {
                await refresh()
              } catch (error) {
                throw new Error(`${summarize(result)}列表刷新失败：${errorMessage(error)}`, { cause: error })
              }
              if (result.failed.length) throw new Error(summarize(result))
              return summarize(result)
            }).finally(() => {
              // 删除按钮可能随列表一起消失；扫描按钮在 busy 结束后才可聚焦。
              requestAnimationFrame(() => scanButton.current?.focus({ preventScroll: true }))
            })
          }}
        />
      )}
    </section>
  )
}
