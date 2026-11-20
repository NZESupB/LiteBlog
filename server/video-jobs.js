// 视频任务：持久化分片、版本化策略、阶段恢复与草稿生命周期。
import { Hono } from 'hono'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, open, readdir, truncate, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { TMP_DIR, db, setSetting } from './db.js'
import { requireAuth } from './auth.js'
import { activeBackend, deleteImage, statStoredFile, verifyStoredFile } from './storage.js'
import { uploadTime } from './media-path.js'
import { enterOperation, isMaintenance } from './maintenance.js'
import { VIDEO_PROFILES, MAX_FRAME_RATE } from './video-profile.js'
import { detectVideoTools } from './video-encoder.js'
import { syncFile } from './video-checkpoints.js'
import { videoReferenced, originalReady, promotePublishedVideo } from './video-publication.js'
import { MiB, CHUNK_BYTES, RETENTION_MS, ACTIVE, TYPES, MAX_BYTES, MAX_JOBS, settings, fail, transaction, referenced, draftActive, assertActive,
  selectionReady, view, persistJob, applySelection, validateIdentity } from './video-job-state.js'
import { verifySource, cleanTemp, cleanStored, ownedStoredFile, forgetStoredFile } from './video-job-files.js'
import { processJob, finalizeKeepOriginal } from './video-job-pipeline.js'

// 任务注册表、启动恢复、创建/接收/完成/取消/过期清理、队列与路由；模块级可变状态只在这里。
const jobs = new Map()
let running = false, preparing = false, stopping = false
// 处理管线读取当前工具探测结果与停机状态，不直接持有本模块变量。
const runtime = { tools: () => tools, stopping: () => stopping }
function restoreJob(row) {
  if (!/^[a-f0-9-]{36}$/.test(row.id)) throw new Error('视频任务 ID 无效')
  const state = JSON.parse(row.snapshot)
  const createdAt = uploadTime(state.createdAt ?? row.created_at)
  const directory = path.join(TMP_DIR, `vjob-${row.id}`)
  const job = { ...state, id: row.id, userId: row.user_id, draftId: row.draft_id, status: row.status === 'awaiting' ? 'queued' : row.status, directory,
    source: state.schemaVersion === 2 ? path.join(directory, 'source') : path.join(TMP_DIR, `vjob-${row.id}.source`),
    createdAt, storageTime: uploadTime(state.storageTime ?? createdAt), expiresAt: state.expiresAt || Date.now() + RETENTION_MS,
    stored: (state.stored || []).map((file) => typeof file === 'string' ? { filename: file, storagePath: file } : file),
    timings: state.timings || {}, processingMs: state.processingMs || 0, controller: new AbortController(), capability: () => tools }
  job.originalReady = originalReady(job)
  if (job.originalReady && !job.selectedVariant) applySelection(job, 'original')
  return job
}
function findJob(id, userId) {
  const live = jobs.get(id)
  if (live) return live.userId === userId ? live : null
  const row = db.prepare('SELECT * FROM video_jobs WHERE id = ? AND user_id = ?').get(id, userId)
  return row ? restoreJob(row) : null
}
async function initialize() {
  let capability
  try { capability = await detectVideoTools() }
  catch (error) { capability = { available: false, error: error.message, supported: [] }; console.warn(`视频工具不可用：${error.message}`) }
  for (const row of db.prepare('SELECT * FROM video_jobs ORDER BY created_at').all()) {
    const job = restoreJob(row)
    if (!ACTIVE.has(job.status)) {
      if (job.status === 'done') { await cleanTemp(job); if (videoReferenced(job)) await cleanStored(job) }
      continue
    }
    jobs.set(job.id, job)
    try {
      if ((!draftActive(job) || job.expiresAt < Date.now()) && !videoReferenced(job)) { await cancel(job); continue }
      await mkdir(job.directory, { recursive: true })
      if (job.received === 0) { const handle = await open(job.source, 'a'); await handle.close() }
      if (originalReady(job)) {
        const original = job.variants.original
        if (!await verifyStoredFile(original.filename, original.backend || job.backend, original.storagePath, original.size, original.hash, job.controller.signal)) {
          job.originalReady = false; original.available = false
          throw new Error('已保存的原件缺失或损坏，不能发布，请重新上传')
        }
      }
      // 保留原文件的意图在重启后仍然有效，且此时暂存可能已被清掉，不能先跑 verifySource。
      if (job.keepOriginal && originalReady(job)) { await finalizeKeepOriginal(job); continue }
      await verifySource(job)
      if (!job.settings?.version && !job.profile) {
        job.settings = settings()
        job.contentType ||= 'video/mp4'
        job.message = '旧任务已验证原件，按固定档位重新开始处理'
      }
      job.error = ''; job.estimatedRemainingMs = null; job.encodingSpeed = null
      if (job.status !== 'receiving' || job.total === job.received) { job.status = 'queued'; job.phase = 'queued'; job.queuedAt ||= Date.now() }
      if (!capability.available && job.status === 'queued') { job.phase = 'waiting'; job.error = capability.error; job.retryable = true }
      persistJob(job)
    } catch (error) { job.status = job.phase = 'failed'; job.error = error.message; job.finishedAt = Date.now(); persistJob(job) }
  }
  // 只处理有持久化任务的目录；未知残留不冒充恢复成功，也不删除未确认所有权的文件。
  return capability
}
let tools
let cleanupTimer
export function startVideoJobs() {
  if (tools) return tools
  stopping = false
  const release = enterOperation('media')
  tools = initialize().finally(release)
  void tools.then(() => scheduleJobs()).catch((error) => console.warn(`恢复视频队列失败：${error.message}`))
  cleanupTimer = setInterval(() => cleanup().catch((error) => console.warn(`清理视频任务失败：${error.message}`)), 60000)
  cleanupTimer.unref()
  return tools
}

export async function draftVideoJobs(userId, draftId) {
  await tools
  return db.prepare('SELECT * FROM video_jobs WHERE user_id = ? AND draft_id = ? ORDER BY created_at').all(userId, draftId).map((row) => view(jobs.get(row.id) || restoreJob(row)))
}
async function cancel(job) {
  if (videoReferenced(job)) throw fail('视频已发布，不能取消上传任务', 409)
  job.status = job.phase = 'cancelled'; job.controller.abort()
  await Promise.allSettled([job.receivingPromise, job.runPromise].filter(Boolean))
  job.status = job.phase = 'cancelled'; job.error = ''; job.retryable = false
  // 处理中途成功但未登记的写入，只在内容确认属于本任务时进入清理集合。
  for (const intent of Object.values(job.storageIntents || {})) {
    if (!job.stored.some((file) => file.storagePath === intent.path) && await verifyStoredFile(intent.name, job.backend, intent.path, intent.size, intent.hash, AbortSignal.timeout(120000))) job.stored.push({ filename: intent.name, storagePath: intent.path })
  }
  await cleanStored(job); await cleanTemp(job)
  db.prepare('DELETE FROM video_artifacts WHERE job_id = ?').run(job.id)
  job.finishedAt ||= Date.now(); job.expiresAt = Date.now() + RETENTION_MS; persistJob(job)
}
export async function cancelDraftVideoJobs(userId, draftId) {
  await tools
  const protectedJobs = []
  for (const row of db.prepare('SELECT * FROM video_jobs WHERE user_id = ? AND draft_id = ?').all(userId, draftId)) {
    const job = jobs.get(row.id) || restoreJob(row)
    if (!videoReferenced(job)) await cancel(job)
    else if (ACTIVE.has(job.status) || job.runPromise) protectedJobs.push(job)
    else await cleanStored(job)
  }
  // 等待其他任务取消后再取快照，包含等待期间新增的保存意图。
  return new Set(protectedJobs.flatMap((job) => [job.poster, job.originalFilename, job.compressedFilename,
    ...job.stored.map((file) => file.filename), ...Object.keys(job.storageIntents || {})]).filter(Boolean))
}
function jobForFilename(userId, name) {
  const row = db.prepare(`SELECT * FROM video_jobs WHERE user_id = ? AND
    (json_extract(snapshot, '$.variants.original.filename') = ? OR json_extract(snapshot, '$.variants.compressed.filename') = ?) LIMIT 1`).get(userId, name, name)
  return row ? jobs.get(row.id) || restoreJob(row) : null
}
export function assertVideoUploadSelected(userId, name) {
  const job = jobForFilename(userId, name)
  if (!job) return name
  const selected = job.variants?.[job.selectedVariant]
  if (job.status === 'cancelled' || selected?.available === false) throw fail('视频版本不可用，请刷新后重试', 409)
  const ready = job.status === 'done' || originalReady(job)
  if (ready && job.filename === name) return name
  // 自动采用在发布请求途中完成时，沿用当前版本，不把迟到的原件重新挂回动态。
  if (ready && selected && job.variants?.original?.filename === name && job.selectionSource !== 'user') return selected.filename
  throw fail('视频原件尚未就绪或版本已改变，请刷新后重试', 409)
}
export async function cleanupPublishedVideoVersions(userId, names) {
  const release = enterOperation('media')
  try {
    const seen = new Set()
    for (const name of names) {
      const job = jobForFilename(userId, name)
      if (!job || seen.has(job.id) || !videoReferenced(job)) continue
      seen.add(job.id)
      if (ACTIVE.has(job.status)) continue
      transaction(() => { promotePublishedVideo(job); persistJob(job) })
      await cleanStored(job)
    }
  } finally { release() }
}
async function cleanup() {
  if (isMaintenance() || stopping) return
  const release = enterOperation('media')
  try {
    for (const [id, job] of jobs) {
      if (job.expiresAt > Date.now() || job.runPromise || job.busy) continue
      if (videoReferenced(job)) {
        if (!ACTIVE.has(job.status)) { await cleanStored(job); jobs.delete(id) }
        continue
      }
      if (job.status !== 'done' && job.status !== 'cancelled') await cancel(job)
      if (!ACTIVE.has(job.status)) jobs.delete(id)
    }
    // 已取消任务只要还有未删掉的文件就保留记录：它是残留清理按任务匹配的依据。
    db.prepare(`DELETE FROM video_jobs WHERE updated_at < ? AND status NOT IN ('receiving', 'queued', 'compressing', 'saving', 'comparing')
      AND (status <> 'cancelled' OR COALESCE(json_array_length(snapshot, '$.stored'), 0) = 0)
      AND NOT EXISTS (SELECT 1 FROM images, json_each(json_array(json_extract(video_jobs.snapshot, '$.filename'),
        json_extract(video_jobs.snapshot, '$.variants.original.filename'), json_extract(video_jobs.snapshot, '$.variants.compressed.filename'))) AS media
        WHERE images.filename = media.value OR images.motion_filename = media.value OR images.poster_filename = media.value)
      AND NOT EXISTS (SELECT 1 FROM drafts WHERE drafts.id = video_jobs.draft_id AND drafts.user_id = video_jobs.user_id AND drafts.status = 'active')`).run(Date.now() - RETENTION_MS)
  } finally { release() }
}

async function createJob(userId, body) {
  const capability = await tools
  if (!capability.available) throw fail(capability.error, 503)
  await cleanup()
  const { draftId, contentType, size, needsPoster = true, livePhoto = false, name = '', clientUploadId } = body
  if (typeof livePhoto !== 'boolean') throw fail('实况视频标记无效')
  if (!TYPES[contentType]) throw fail('不支持的视频格式，请上传 MP4 / MOV / WebM')
  if (size !== null && (!Number.isSafeInteger(size) || size <= 0)) throw fail('视频大小无效')
  if (size > MAX_BYTES) throw fail(`原视频不能超过 ${(MAX_BYTES / MiB).toFixed(0)}MiB`, 413)
  const identity = validateIdentity(body)
  if (clientUploadId) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(clientUploadId)) throw fail('客户端上传标识无效')
    const key = db.prepare('SELECT job_id FROM video_upload_keys WHERE user_id = ? AND client_id = ?').get(userId, clientUploadId)
    if (key) {
      const existing = findJob(key.job_id, userId)
      if (existing.draftId !== (draftId || null) || existing.total !== size || existing.identity?.fingerprint !== identity?.fingerprint || existing.contentType !== contentType || existing.needsPoster !== needsPoster || Boolean(existing.livePhoto) !== livePhoto) throw fail('此上传标识已绑定另一文件或草稿', 409)
      if (existing.status === 'cancelled') throw fail('任务已取消，请新建上传', 410)
      await existing.initializing
      return existing
    }
  }
  if ([...jobs.values()].filter((job) => ACTIVE.has(job.status)).length >= MAX_JOBS) throw fail('视频任务已满，请等待当前视频处理完成', 429)
  const id = randomUUID(), createdAt = Date.now(), directory = path.join(TMP_DIR, `vjob-${id}`)
  const job = { id, schemaVersion: 2, userId, draftId: draftId || null, contentType, total: size, received: 0, status: 'receiving', phase: 'receiving',
    source: path.join(directory, 'source'), directory, identity, clientUploadId: clientUploadId || '', needsPoster, livePhoto, originalReady: false, name: String(name).slice(0, 255),
    settings: { ...settings(), ...(livePhoto ? { enabled: true } : {}) }, encoder: capability.encoder, backend: activeBackend(), controller: new AbortController(), stored: [],
    createdAt, storageTime: createdAt, expiresAt: createdAt + RETENTION_MS, timings: {}, processingMs: 0, capability: () => tools }
  assertActive(job); jobs.set(id, job)
  try {
    transaction(() => { persistJob(job); if (clientUploadId) db.prepare('INSERT INTO video_upload_keys (user_id, client_id, job_id) VALUES (?, ?, ?)').run(userId, clientUploadId, id) })
    job.initializing = (async () => { await mkdir(directory); await writeFile(job.source, '', { flag: 'wx' }); await syncFile(job.source); await syncFile(directory) })()
    await job.initializing
  } catch (error) { jobs.delete(id); db.prepare('DELETE FROM video_jobs WHERE id = ?').run(id); await cleanTemp(job); throw error }
  return job
}
async function receive(job, request, offset, limit = CHUNK_BYTES) {
  assertActive(job)
  if (!Number.isSafeInteger(offset) || offset < 0) throw fail('分片偏移无效')
  const duplicate = db.prepare('SELECT * FROM video_chunks WHERE job_id = ? AND offset = ?').get(job.id, offset)
  if (job.busy || (job.status !== 'receiving' && !duplicate)) throw fail('任务暂时不能接收分片，请查询进度后重试', 409)
  if (offset !== job.received && !duplicate) throw fail('分片偏移不匹配，请查询已接收进度', 409)
  if (!request.body) throw fail('没有收到视频分片')
  const expectedHash = job.identity?.hashes[offset / CHUNK_BYTES]
  if (job.identity && (!expectedHash || offset % CHUNK_BYTES !== 0)) throw fail('分片序号无效')
  const declared = Number(request.headers.get('content-length') || 0)
  const expectedSize = job.identity ? Math.min(CHUNK_BYTES, job.total - offset) : null
  if (declared > limit || (!duplicate && offset + declared > (job.total ?? MAX_BYTES))) throw fail('视频分片超过大小限制', 413)
  job.busy = true
  job.receivingPromise = (async () => {
    let bytes = 0
    const hash = createHash('sha256')
    try {
      await pipeline(Readable.fromWeb(request.body), new Transform({ transform(chunk, _encoding, done) {
        bytes += chunk.length
        if (bytes > limit || (!duplicate && offset + bytes > (job.total ?? MAX_BYTES))) return done(fail('视频分片超过大小限制', 413))
        hash.update(chunk); done(null, chunk)
      } }), duplicate ? new Writable({ write(_chunk, _encoding, done) { done() } }) : createWriteStream(job.source, { flags: 'r+', start: offset }), { signal: job.controller.signal })
      assertActive(job)
      if (!bytes || (declared && bytes !== declared) || (expectedSize !== null && bytes !== expectedSize)) throw fail('视频分片不完整，请重试')
      const digest = hash.digest('hex')
      if ((expectedHash && digest !== expectedHash) || (duplicate && (bytes !== duplicate.size || digest !== duplicate.hash))) throw fail('分片内容与原文件不一致', 409)
      if (!duplicate) {
        await syncFile(job.source)
        const previous = job.received
        try { transaction(() => {
          db.prepare('INSERT INTO video_chunks (job_id, offset, size, hash) VALUES (?, ?, ?, ?)').run(job.id, offset, bytes, digest)
          job.received += bytes; job.expiresAt = Date.now() + RETENTION_MS; persistJob(job)
        }) } catch (error) { job.received = previous; throw error }
      }
    } catch (error) {
      if (!duplicate) { await truncate(job.source, offset); await syncFile(job.source) }
      throw error
    } finally { job.busy = false }
  })()
  await job.receivingPromise
  if (job.total !== null && job.received === job.total && job.status === 'receiving') complete(job)
}
function scheduleJobs() {
  void drainPreparation().catch((error) => console.warn(`原件准备失败：${error.message}`))
  void drain().catch((error) => console.warn(`视频队列执行失败：${error.message}`))
}
async function drainPreparation() {
  if (preparing || stopping || isMaintenance()) return
  const release = enterOperation('media'); preparing = true
  try {
    for (;;) {
      if (stopping) break
      const job = [...jobs.values()].find((item) => item.status === 'queued' && !originalReady(item) && item.phase !== 'waiting' && !item.runPromise)
      if (!job) break
      job.runPromise = processJob(job, runtime, true)
      try { await job.runPromise } finally { job.runPromise = null }
      void drain().catch((error) => console.warn(`视频队列执行失败：${error.message}`))
    }
  } finally { preparing = false; release() }
}
async function drain() {
  if (running || stopping || isMaintenance()) return
  const release = enterOperation('media'); running = true
  try {
    for (;;) {
      if (stopping) break
      const job = [...jobs.values()].find((item) => item.status === 'queued' && originalReady(item) && item.phase !== 'waiting' && !item.runPromise)
      if (!job) break
      job.runPromise = processJob(job, runtime)
      try { await job.runPromise } finally { job.runPromise = null }
    }
  } finally { running = false; release() }
}
function complete(job) {
  assertActive(job)
  if (job.status !== 'receiving') return
  if (job.busy || job.received <= 0 || (job.total !== null && job.received !== job.total)) throw fail('视频尚未完整接收', 409)
  job.total = job.received; job.status = job.phase = 'queued'; job.queuedAt = Date.now()
  job.timings.uploading = job.queuedAt - job.createdAt; persistJob(job)
  scheduleJobs()
}
export const videoJobsApp = new Hono()
videoJobsApp.use('*', requireAuth)
videoJobsApp.use('*', async (_c, next) => { await tools; if (stopping) throw fail('服务正在停止，请稍后续传', 503); await next() })
videoJobsApp.onError((error, c) => c.json({ error: error.name === 'AbortError' ? '视频上传已停止' : error.message }, error.status || 500))
videoJobsApp.get('/config', async (c) => c.json({ ...settings(), ...(await tools), profiles: VIDEO_PROFILES, maxBytes: MAX_BYTES, chunkBytes: CHUNK_BYTES,
  codec: 'hevc', maxFps: MAX_FRAME_RATE, resolution: 'original', livePhotoCompression: true, retentionMs: RETENTION_MS }))
videoJobsApp.put('/config', async (c) => {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body.enabled !== 'boolean' || Object.keys(body).some((key) => key !== 'enabled')) throw fail('视频采用固定档位，仅允许修改自动压缩开关')
  setSetting('video_compress_enabled', String(body.enabled)); return c.json({ ok: true, ...settings() })
})
videoJobsApp.post('/init', async (c) => {
  const body = await c.req.json().catch(() => null)
  if (!body || !Number.isSafeInteger(body.size)) throw fail('视频大小无效')
  return c.json(view(await createJob(c.get('user').id, { ...body, contentType: String(body.contentType || ''), needsPoster: body.needsPoster !== false })), 201)
})
videoJobsApp.post('/', async (c) => {
  const length = c.req.header('content-length')
  const job = await createJob(c.get('user').id, { draftId: c.req.query('draftId'), contentType: String(c.req.header('content-type') || '').split(';')[0].trim().toLowerCase(), size: length ? Number(length) : null })
  try { await receive(job, c.req.raw, 0, MAX_BYTES); complete(job); return c.json({ ...view(job), status: 'saving', size: job.received }, 202) }
  catch (error) { await cancel(job); throw error }
})
videoJobsApp.use('/:id/*', async (c, next) => {
  const job = findJob(c.req.param('id'), c.get('user').id)
  if (!job) throw fail('上传任务不存在或已过期', 404)
  c.set('videoJob', job); await next()
})
videoJobsApp.get('/:id', (c) => {
  const job = findJob(c.req.param('id'), c.get('user').id)
  if (!job) throw fail('上传任务不存在或已过期', 404)
  return c.json(view(job))
})
videoJobsApp.post('/:id/chunk', async (c) => {
  if (!/^\d+$/.test(c.req.query('offset') || '')) throw fail('分片偏移无效')
  const job = c.get('videoJob'); await receive(job, c.req.raw, Number(c.req.query('offset'))); return c.json(view(job))
})
videoJobsApp.post('/:id/complete', (c) => { const job = c.get('videoJob'); complete(job); return c.json(view(job), 202) })
videoJobsApp.post('/:id/select', async (c) => {
  const job = c.get('videoJob'), body = await c.req.json().catch(() => null)
  if (!body || !['original', 'compressed'].includes(body.variant)) throw fail('请选择原文件或压缩版本')
  assertActive(job)
  const ready = () => originalReady(job) && (body.variant === 'original' || selectionReady(job))
  if (!ready()) throw fail('所选视频版本尚未就绪', 409)
  if (selectionReady(job)) await job.runPromise
  assertActive(job)
  if (!ready()) throw fail('任务状态已改变，请刷新后重试', 409)
  if (referenced(job.filename) || Object.values(job.variants || {}).some((variant) => referenced(variant.filename))) throw fail('视频已发布，不能修改版本', 409)
  const selected = job.variants?.[body.variant]
  if (!selected || selected.available === false || !selected.codec) throw fail('所选版本不可用或未经视频探测验证', 409)
  const pending = db.prepare('SELECT * FROM pending_uploads WHERE filename = ? AND user_id = ?').get(selected.filename, job.userId)
  if (!pending || (pending.draft_id || null) !== job.draftId || pending.hash !== selected.hash) throw fail('此版本不再属于当前草稿', 409)
  const previous = { ...job }
  try { transaction(() => {
    applySelection(job, body.variant)
    job.selectionSource = 'user'; job.selectionUpdatedAt = Date.now()
    job.keepOriginal = body.variant === 'original'
    if (!ACTIVE.has(job.status)) { job.retryable = false; job.status = job.phase = 'done'; job.finishedAt ||= Date.now(); job.progress = 100 }
    job.message = `已采用${body.variant === 'original' ? '原文件' : '压缩版本'}${job.error ? '；处理失败原因仍保留' : ''}`
    persistJob(job)
  }) } catch (error) {
    for (const key of ['filename', 'selectedVariant', 'storagePath', 'size', 'codec', 'duration', 'selectionSource', 'selectionUpdatedAt', 'keepOriginal', 'retryable', 'status', 'phase', 'finishedAt', 'progress', 'message']) job[key] = previous[key]
    throw error
  }
  if (job.keepOriginal) {
    // 采用原文件后压缩没有继续的意义：中断编码并等它按「仅原文件」收尾，避免继续空转。
    job.compressionController?.abort(new DOMException('已按你的选择保留原文件', 'AbortError'))
    await job.runPromise
    await finalizeKeepOriginal(job)
  } else if (!ACTIVE.has(job.status)) await cleanTemp(job)
  return c.json(view(job))
})
videoJobsApp.post('/:id/resume', async (c) => {
  const job = c.get('videoJob')
  if (job.status === 'receiving') {
    const body = await c.req.json(), identity = validateIdentity(body)
    if (!identity || body.size !== job.total || (job.identity && identity.fingerprint !== job.identity.fingerprint)) throw fail('请选择原始视频，文件身份不匹配', 409)
    for (const chunk of db.prepare('SELECT * FROM video_chunks WHERE job_id = ?').all(job.id)) {
      if (chunk.offset % CHUNK_BYTES !== 0 || chunk.hash !== identity.hashes[chunk.offset / CHUNK_BYTES]) throw fail('旧任务分片无法匹配新清单，请取消后重新上传', 409)
    }
    job.identity = identity; job.expiresAt = Date.now() + RETENTION_MS; persistJob(job)
  } else if (job.retryable) {
    assertActive(job); job.retryable = false; job.error = ''; job.keepOriginal = false; job.status = job.phase = 'queued'; persistJob(job); scheduleJobs()
  }
  return c.json(view(job))
})
videoJobsApp.delete('/:id', async (c) => {
  const job = findJob(c.req.param('id'), c.get('user').id)
  if (!job) throw fail('上传任务不存在或已过期', 404)
  await cancel(job); return c.json({ ok: true })
})
// 已取消任务遗留的文件：归属规则与取消时的清理相同。单个任务查不了时报告原因，不影响其他任务。
// 残留扫描与删除共用同一个任务对象：放进注册表，避免两个请求各自恢复快照后互相覆盖；
// 取消流程的清理仍在进行时跳过该任务。
function cancelledJob(row) {
  let job = jobs.get(row.id)
  if (!job) { job = restoreJob(row); jobs.set(job.id, job) }
  return job.cleanupPromise ? null : job
}
export async function cancelledVideoFiles(onError) {
  await tools
  const files = []
  for (const row of db.prepare("SELECT * FROM video_jobs WHERE status = 'cancelled' ORDER BY created_at").all()) {
    const job = cancelledJob(row)
    if (!job) continue
    for (const file of [...job.stored]) {
      try {
        const target = await ownedStoredFile(job, file)
        if (!target) continue
        // 归本任务却已不在存储里：登记没有意义了，忘掉它，任务记录才能被过期清理回收。
        if (!(await statStoredFile(target.backend, target.path, AbortSignal.timeout(15000)))) forgetStoredFile(job, file)
        else files.push({ jobId: job.id, userId: job.userId, filename: file.filename, ...target })
      } catch (error) { onError(job, file, error) }
    }
  }
  return files
}
// 删除只在一个请求内串行：同一任务的并发删除排队，后一个会看到已更新的 stored。
const removals = new Map()
export function removeCancelledVideoFile(jobId, filename) {
  const previous = removals.get(jobId) || Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
    const row = db.prepare("SELECT * FROM video_jobs WHERE id = ? AND status = 'cancelled'").get(jobId)
    const job = row && cancelledJob(row)
    if (!job) throw fail('视频任务状态已改变', 409)
    const file = job.stored.find((entry) => entry.filename === filename)
    const target = file && await ownedStoredFile(job, file)
    if (!target) throw fail('文件已不属于这个已取消的任务', 409)
    await deleteImage(file.filename, target.backend, target.path)
    forgetStoredFile(job, file)
  })
  removals.set(jobId, next)
  return next.finally(() => { if (removals.get(jobId) === next) removals.delete(jobId) })
}
export function videoJobsBusy() { return running || preparing || [...jobs.values()].some((job) => ACTIVE.has(job.status) || job.busy) }
export async function stopVideoJobs() {
  stopping = true; clearInterval(cleanupTimer); await tools
  for (const job of jobs.values()) if (ACTIVE.has(job.status)) job.controller.abort(new DOMException('服务停止，保留检查点', 'AbortError'))
  await Promise.allSettled([...jobs.values()].flatMap((job) => [job.runPromise, job.cleanupPromise, job.receivingPromise]).filter(Boolean))
  for (const job of jobs.values()) if (ACTIVE.has(job.status)) persistJob(job)
  jobs.clear(); running = preparing = false; tools = null; cleanupTimer = null
}
export async function resetVideoJobsAfterRestore() {
  if (videoJobsBusy()) throw fail('仍有视频任务未结束，无法清空恢复前状态', 409)
  for (const job of jobs.values()) await cleanTemp(job)
  for (const entry of await readdir(TMP_DIR, { withFileTypes: true })) {
    if (/^vjob-[a-f0-9-]{36}(?:\.(?:source|output\.mp4|poster\.jpg))?$/.test(entry.name)) await rm(path.join(TMP_DIR, entry.name), { recursive: true, force: true })
  }
  jobs.clear(); running = preparing = false
}
