// 视频任务的文件侧：原件校验、产物保存意图、媒体登记，以及暂存与已存文件清理。
import { randomBytes } from 'node:crypto'
import { open, rm, stat, truncate, unlink } from 'node:fs/promises'
import path from 'node:path'
import { TMP_DIR, db } from './db.js'
import { putFileFromTemp, deleteImage, reserveMediaName, verifyStoredFile } from './storage.js'
import { mediaDateParts, datedMediaPath, conflictMediaPath } from './media-path.js'
import { hashFile, syncFile } from './video-checkpoints.js'
import { CHUNK_BYTES, assertActive, persistJob, referenced, transaction } from './video-job-state.js'

export function filename(ext, time) {
  const p = mediaDateParts(time)
  return reserveMediaName(() => `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}-${randomBytes(4).toString('hex')}${ext}`)
}
export async function verifySource(job) {
  const size = (await stat(job.source)).size
  if (size < job.received) throw new Error('原件长度小于已确认上传记录，请取消后重新上传')
  if (size > job.received) { await truncate(job.source, job.received); await syncFile(job.source) }
  const chunks = db.prepare('SELECT * FROM video_chunks WHERE job_id = ? ORDER BY offset').all(job.id)
  let offset = 0
  for (const chunk of chunks) {
    if (chunk.offset !== offset || chunk.size <= 0 || await hashFile(job.source, { start: offset, end: offset + chunk.size - 1, signal: job.controller.signal }) !== chunk.hash) throw new Error('已确认分片缺失或损坏，请取消后重新上传')
    offset += chunk.size
  }
  if (chunks.length && offset !== job.received) throw new Error('上传分片记录不完整')
  if (!chunks.length && job.received > 0) {
    // 旧任务没有分片清单，只接受现有原件完整前缀，后续新分片继续逐片校验。
    for (let start = 0; start < job.received; start += CHUNK_BYTES) {
      const size = Math.min(CHUNK_BYTES, job.received - start)
      const hash = await hashFile(job.source, { start, end: start + size - 1, signal: job.controller.signal })
      db.prepare('INSERT INTO video_chunks (job_id, offset, size, hash) VALUES (?, ?, ?, ?)').run(job.id, start, size, hash)
    }
    job.message = '已验证旧任务原件；后续处理采用固定档位'
  }
}
export async function cleanTemp(job) {
  await rm(job.directory, { recursive: true, force: true })
  for (const suffix of ['source', 'output.mp4', 'poster.jpg']) await unlink(path.join(TMP_DIR, `vjob-${job.id}.${suffix}`)).catch((error) => { if (error.code !== 'ENOENT') throw error })
}
export function cleanStored(job) {
  if (job.cleanupPromise) return job.cleanupPromise
  job.cleanupPromise = performStoredCleanup(job).finally(() => { job.cleanupPromise = null })
  return job.cleanupPromise
}
async function performStoredCleanup(job) {
  for (const file of [...job.stored]) {
    if (referenced(file.filename)) continue
    const pending = db.prepare('SELECT * FROM pending_uploads WHERE filename = ?').get(file.filename)
    if (pending && (pending.user_id !== job.userId || (pending.draft_id || null) !== job.draftId)) continue
    const intent = job.storageIntents?.[file.filename]
    if (!pending && (!intent || !await verifyStoredFile(file.filename, job.backend, intent.path, intent.size, intent.hash, AbortSignal.timeout(120000)))) continue
    // 单个文件删除失败只影响它自己：记录原因并保留 stored 与 pending 登记供后续重试，
    // 不中断取消、启动恢复与过期清理这些依赖本函数的流程（否则任务会卡在中间态或拖垮队列）。
    try {
      await deleteImage(file.filename, pending?.storage || job.backend, file.storagePath || pending?.storage_path || file.filename)
    } catch (error) {
      console.warn(`视频任务 ${job.id} 清理文件 ${file.filename} 失败，已保留登记待重试：${error.message}`)
      continue
    }
    db.prepare('DELETE FROM pending_uploads WHERE filename = ? AND user_id = ?').run(file.filename, job.userId)
    for (const variant of Object.values(job.variants || {})) if (variant.filename === file.filename) variant.available = false
    job.stored.splice(job.stored.indexOf(file), 1); persistJob(job)
  }
}
export async function faststart(file) {
  const handle = await open(file, 'r')
  try {
    const size = (await handle.stat()).size, header = Buffer.alloc(16)
    let offset = 0
    for (let count = 0; count < 256 && offset + 8 <= size; count++) {
      if ((await handle.read(header, 0, 16, offset)).bytesRead < 8) return false
      const type = header.toString('ascii', 4, 8)
      if (type === 'moov') return true
      if (type === 'mdat') return false
      const length = header.readUInt32BE(0), atomSize = length === 1 ? Number(header.readBigUInt64BE(8)) : length
      if (!Number.isSafeInteger(atomSize) || atomSize < 8 || offset + atomSize > size) return false
      offset += atomSize
    }
    return false
  } finally { await handle.close() }
}
export async function saveOutput(job, name, file, type, hash) {
  const size = (await stat(file)).size
  job.storageIntents ||= {}
  let intent = job.storageIntents[name]
  if (!intent) {
    intent = { name, path: job.backend === 'webdav' ? datedMediaPath(name, job.storageTime) : name, size, hash, state: 'planned' }
    job.storageIntents[name] = intent; persistJob(job)
  }
  if (intent.size !== size || intent.hash !== hash) throw new Error('保存产物与持久化意图不一致')
  const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(30 * 60 * 1000)])
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      assertActive(job)
      if (intent.state !== 'planned' && await verifyStoredFile(name, job.backend, intent.path, size, hash, signal)) break
      intent.state = 'writing'; persistJob(job)
      try { await putFileFromTemp(name, file, size, type, intent.path, job.backend, signal, { exclusive: true }); break }
      catch (error) {
        if ((error.code === 'STORAGE_CONFLICT' || error.code === 'EEXIST') && await verifyStoredFile(name, job.backend, intent.path, size, hash, signal)) break
        if (error.code !== 'STORAGE_CONFLICT' || attempt === 2) throw error
        intent.path = conflictMediaPath(intent.path); intent.state = 'planned'; persistJob(job)
      }
    }
    intent.state = 'confirmed'
    if (!job.stored.some((entry) => entry.filename === name)) job.stored.push({ filename: name, storagePath: intent.path })
    persistJob(job); assertActive(job)
    return intent.path
  } catch (error) { error.retryable = true; throw error }
}
export function registerMedia(work) {
  try { return transaction(work) } catch (error) { error.retryable = true; throw error }
}
export function registerPending(job, name, hash, storagePath) {
  const existing = db.prepare('SELECT * FROM pending_uploads WHERE filename = ?').get(name)
  if (existing) {
    if (existing.user_id !== job.userId || (existing.draft_id || null) !== job.draftId || existing.hash !== hash || existing.storage !== job.backend || existing.storage_path !== storagePath) throw new Error('媒体登记与任务归属不一致')
    return
  }
  db.prepare('INSERT INTO pending_uploads (filename, hash, storage, user_id, draft_id, storage_path) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, hash, job.backend, job.userId, job.draftId, storagePath)
}
