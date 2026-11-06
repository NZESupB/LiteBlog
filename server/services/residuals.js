// 残留文件扫描与删除：只匹配有证据的文件，由用户确认后删除。
// 删除时客户端只提交扫描结果的 id，服务端重新扫描取交集，不接受任何路径。
import { createHash } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { TMP_DIR, UPLOAD_DIR, db } from '../db.js'
import { enterOperation } from '../maintenance.js'
import { LOCAL, WEBDAV, deleteImage, statStoredFile } from '../storage.js'
import * as webdav from '../webdav.js'
import { referenced } from '../video-job-state.js'
import { cancelledVideoFiles, removeCancelledVideoFile } from '../video-jobs.js'
import { mediaFiles } from './media.js'
import { UPLOAD_NAME_RE } from './site.js'

// 无记录的文件可能还在写入途中，或刚发生过删除失败，够旧才算残留。
const UNRECORDED_MIN_AGE_MS = 24 * 60 * 60 * 1000
const TEMP_NAME_RE = /^vjob-([a-f0-9-]{36})(?:\.(?:source|output\.mp4|poster\.jpg))?$/
const MAX_LISTED = 500
const DRAFT_ENDED = { abandoned: '草稿已丢弃', published: '草稿已发布，此文件未被采用' }

const fileKey = (backend, relativePath) => `${backend}:${relativePath}`
const safeRelative = (value) => Boolean(value) && !path.isAbsolute(value) && !String(value).split(/[\\/]/).includes('..')

function snapshotNames(snapshot) {
  const state = JSON.parse(snapshot)
  return [state.filename, state.originalFilename, state.compressedFilename, state.poster,
    ...(state.stored || []).map((file) => (typeof file === 'string' ? file : file.filename)),
    ...Object.keys(state.storageIntents || {}),
    ...Object.values(state.variants || {}).map((variant) => variant.filename)].filter(Boolean)
}

// 仍在使用的文件。任何一项命中都不进入候选：发布引用、进行中或已完成的任务、未结束的草稿。
function references() {
  const imageNames = new Set(), imagePaths = new Set(), jobNames = new Set(), activePending = new Set(), allPending = new Set(), allImageJobs = new Set()
  const images = db.prepare('SELECT filename, storage, storage_path, motion_filename, motion_storage, motion_path, poster_filename, poster_storage, poster_path FROM images').all()
  for (const row of images) {
    for (const file of mediaFiles(row)) {
      imageNames.add(file.filename)
      imagePaths.add(fileKey(file.storage, file.path))
    }
  }
  for (const row of db.prepare('SELECT filename, status FROM image_jobs WHERE filename IS NOT NULL').all()) {
    allImageJobs.add(row.filename)
    if (row.status !== 'cancelled') jobNames.add(row.filename)
  }
  for (const row of db.prepare("SELECT snapshot FROM video_jobs WHERE status <> 'cancelled'").all()) {
    for (const name of snapshotNames(row.snapshot)) jobNames.add(name)
  }
  const pending = db.prepare(`SELECT p.filename, p.draft_id, d.status FROM pending_uploads p LEFT JOIN drafts d ON d.id = p.draft_id`).all()
  for (const row of pending) {
    allPending.add(row.filename)
    if (!row.draft_id || row.status === 'active') activePending.add(row.filename)
  }
  return { imageNames, imagePaths, jobNames, activePending, allPending, allImageJobs }
}

// WebDAV 不可用时不让整次扫描失败：跳过并如实告知，本地结果照常返回。
function createProbe(warnings) {
  let reason = '', skipped = 0
  return {
    async stat(backend, relativePath) {
      if (backend === LOCAL) {
        try { return await statStoredFile(LOCAL, relativePath) } catch (error) {
          warnings.push(`无法读取 ${relativePath}：${error.message}`)
          return null
        }
      }
      if (!reason && !webdav.isConnected()) reason = '尚未配置 WebDAV'
      if (!reason) {
        try { return await statStoredFile(WEBDAV, relativePath, AbortSignal.timeout(15000)) } catch (error) { reason = error.message }
      }
      skipped++
      return null
    },
    finish() {
      if (skipped) warnings.push(`有 ${skipped} 个 WebDAV 文件未能检查（${reason}），恢复连接后请重新扫描。`)
    },
  }
}

async function* walkFiles(root, relative = '') {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name
    // 符号链接既不是 isDirectory 也不是 isFile，不跟随。
    if (entry.isDirectory()) yield* walkFiles(root, child)
    else if (entry.isFile()) yield { relative: child, name: entry.name }
  }
}

async function directorySize(target) {
  const info = await stat(target)
  if (!info.isDirectory()) return { size: info.size, modifiedAt: info.mtimeMs }
  let size = 0, modifiedAt = info.mtimeMs
  for await (const file of walkFiles(target)) {
    const child = await stat(path.join(target, file.relative))
    size += child.size
    modifiedAt = Math.max(modifiedAt, child.mtimeMs)
  }
  return { size, modifiedAt }
}

async function collect() {
  const refs = references()
  const warnings = []
  const probe = createProbe(warnings)
  const users = new Map(db.prepare('SELECT id, name FROM users').all().map((row) => [row.id, row.name]))
  const items = new Map()
  const seen = new Set()
  const add = (item) => {
    const key = fileKey(item.backend, item.path)
    if (seen.has(key)) return
    seen.add(key)
    const id = createHash('sha256').update([item.source, item.backend, item.path, item.relatedId].join('\0')).digest('hex').slice(0, 24)
    const root = item.backend === WEBDAV ? webdav.config().folder : item.source === 'temp' ? 'tmp' : 'uploads'
    items.set(id, { ...item, id, location: `${root}/${item.path}`, owner: users.get(item.userId) || '' })
  }
  const recorded = async (candidate) => {
    const { backend, path: relativePath, filename } = candidate
    if (![LOCAL, WEBDAV].includes(backend)) return
    if (!safeRelative(relativePath)) { warnings.push(`已跳过路径异常的记录：${filename}`); return }
    if (refs.imageNames.has(filename) || refs.imagePaths.has(fileKey(backend, relativePath)) || refs.jobNames.has(filename)) return
    const info = await probe.stat(backend, relativePath)
    if (info) add({ ...candidate, ...info, evidence: 'recorded' })
  }

  // 1. 已取消的视频任务：任务快照里登记过、且确认归属本任务的文件。
  const videoFiles = await cancelledVideoFiles((job, file, error) => warnings.push(`无法确认视频任务 ${job.id} 的文件 ${file.filename}：${error.message}`))
  for (const file of videoFiles) {
    await recorded({ source: 'video-job', backend: file.backend, path: file.path, filename: file.filename, userId: file.userId, relatedId: file.jobId, reason: '视频任务已取消，取消时未能删除此文件' })
  }
  // 2. 已取消的 AI 配图任务：记录里的文件仍然存在。
  for (const row of db.prepare("SELECT id, user_id, filename, storage, storage_path FROM image_jobs WHERE status = 'cancelled' AND filename IS NOT NULL").all()) {
    if (refs.activePending.has(row.filename)) continue
    await recorded({ source: 'image-job', backend: row.storage, path: row.storage_path || row.filename, filename: row.filename, userId: row.user_id, relatedId: row.id, reason: 'AI 配图任务已取消，文件未被采用' })
  }
  // 3. 已结束草稿的待引用登记。留一小时余量，避开发布后台清理正在进行的窗口；
  //    已发布草稿只认发布前上传的文件，其他标签页在发布后继续上传的不算。
  const pending = db.prepare(`SELECT p.filename, p.storage, p.storage_path, p.user_id, p.draft_id, d.status FROM pending_uploads p LEFT JOIN drafts d ON d.id = p.draft_id
    WHERE p.draft_id IS NOT NULL AND p.created_at < datetime('now', '-1 hour')
      AND (d.id IS NULL OR d.status = 'abandoned' OR (d.status = 'published' AND p.created_at <= d.updated_at))`).all()
  for (const row of pending) {
    await recorded({ source: 'draft-pending', backend: row.storage, path: row.storage_path || row.filename, filename: row.filename, userId: row.user_id, relatedId: row.draft_id, reason: DRAFT_ENDED[row.status] || '草稿已不存在' })
  }
  // 4. 视频暂存：data/tmp 下按任务 ID 命名的条目。
  const jobStatus = new Map(db.prepare('SELECT id, status FROM video_jobs').all().map((row) => [row.id, row.status]))
  const owners = new Map(db.prepare('SELECT id, user_id FROM video_jobs').all().map((row) => [row.id, row.user_id]))
  const now = Date.now()
  for (const entry of await readdir(TMP_DIR)) {
    const jobId = TEMP_NAME_RE.exec(entry)?.[1]
    if (!jobId) continue
    const status = jobStatus.get(jobId)
    if (status && status !== 'cancelled') continue
    const info = await directorySize(path.join(TMP_DIR, entry))
    if (!status && now - info.modifiedAt < UNRECORDED_MIN_AGE_MS) continue
    add({ source: 'temp', backend: LOCAL, path: entry, filename: entry, userId: owners.get(jobId), relatedId: jobId, ...info,
      evidence: status ? 'recorded' : 'unrecorded', reason: status ? '视频任务已取消，暂存文件未清理' : '视频暂存对应的任务记录已不存在' })
  }
  // 5. data/uploads 里任何记录都查不到的媒体文件（比如撤图时删除失败）。文件名不符合媒体命名的一律不碰。
  for await (const file of walkFiles(UPLOAD_DIR)) {
    if (!UPLOAD_NAME_RE.test(file.name) || seen.has(fileKey(LOCAL, file.relative))) continue
    if (refs.imageNames.has(file.name) || refs.imagePaths.has(fileKey(LOCAL, file.relative)) || refs.jobNames.has(file.name) || refs.allPending.has(file.name) || refs.allImageJobs.has(file.name)) continue
    const info = await probe.stat(LOCAL, file.relative)
    if (!info || now - info.modifiedAt < UNRECORDED_MIN_AGE_MS) continue
    add({ source: 'orphan-file', backend: LOCAL, path: file.relative, filename: file.name, relatedId: '', ...info, evidence: 'unrecorded', reason: '没有任何动态、草稿或任务记录指向此文件' })
  }
  probe.finish()
  const list = [...items.values()].sort((a, b) => (a.evidence === b.evidence ? (a.modifiedAt || 0) - (b.modifiedAt || 0) : a.evidence === 'recorded' ? -1 : 1))
  return { items: list, warnings }
}

// 扫描/删除读写媒体与登记，登记为媒体操作：数据库恢复会等它结束，进行中也不会被恢复切走。
async function asMediaOperation(work) {
  const release = enterOperation('media')
  try { return await work() } finally { release() }
}

export function scanResiduals() { return asMediaOperation(scan) }
async function scan() {
  const { items, warnings } = await collect()
  return {
    items: items.slice(0, MAX_LISTED),
    total: items.length,
    totalBytes: items.reduce((sum, item) => sum + (item.size || 0), 0),
    warnings,
    scannedAt: Date.now(),
  }
}

const stillCancelledImage = (item) => Boolean(db.prepare("SELECT 1 FROM image_jobs WHERE id = ? AND status = 'cancelled' AND filename = ?").get(item.relatedId, item.filename))
// 已丢弃的草稿重新打开会恢复成 active（ensureDraft），所以删除前要按当前状态再判一次。
const stillEndedDraftFile = (item) => Boolean(db.prepare(`SELECT 1 FROM pending_uploads p LEFT JOIN drafts d ON d.id = p.draft_id
  WHERE p.filename = ? AND p.draft_id = ? AND (d.id IS NULL OR d.status = 'abandoned' OR (d.status = 'published' AND p.created_at <= d.updated_at))`).get(item.filename, item.relatedId))

async function removeItem(item) {
  if (item.source === 'temp') {
    const status = db.prepare('SELECT status FROM video_jobs WHERE id = ?').get(item.relatedId)?.status
    if (status && status !== 'cancelled') throw new Error('视频任务已恢复，已跳过')
    await rm(path.join(TMP_DIR, item.path), { recursive: true, force: true })
    return
  }
  // 重新扫描到这里之间可能隔着多次网络请求，删除前最后确认一次。
  if (referenced(item.filename)) throw new Error('文件已被动态引用，已跳过')
  if (item.source === 'video-job') {
    await removeCancelledVideoFile(item.relatedId, item.filename)
    return
  }
  if (item.source === 'image-job' && !stillCancelledImage(item)) throw new Error('配图任务已重新生成，已跳过')
  if (item.source === 'draft-pending' && !stillEndedDraftFile(item)) throw new Error('草稿已重新打开，已跳过')
  await deleteImage(item.filename, item.backend, item.path)
  if (item.source === 'image-job') db.prepare("UPDATE image_jobs SET filename = NULL, storage = NULL, storage_path = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'cancelled'").run(item.relatedId)
  if (item.source === 'draft-pending') db.prepare('DELETE FROM pending_uploads WHERE filename = ? AND draft_id = ?').run(item.filename, item.relatedId)
}

export function deleteResiduals(ids) { return asMediaOperation(() => removeSelected(ids)) }
async function removeSelected(ids) {
  const wanted = new Set(ids)
  const { items } = await collect()
  const deleted = [], failed = []
  let freedBytes = 0
  for (const item of items) {
    if (!wanted.delete(item.id)) continue
    try {
      await removeItem(item)
      deleted.push(item.id)
      freedBytes += item.size || 0
    } catch (error) {
      console.warn(`删除残留文件 ${item.location} 失败：${error.message}`)
      failed.push({ id: item.id, filename: item.filename, error: error.message })
    }
  }
  // 剩下的 id 在重新扫描时已不再匹配（文件已变化或已被处理），不做任何操作。
  return { deleted: deleted.length, failed, stale: wanted.size, freedBytes }
}
