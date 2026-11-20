// 视频任务的无状态部分：常量与配置、快照/视图/持久化、选版与版本对比、分片身份校验。
// 不持有任务注册表或队列状态（它们只在 video-jobs.js）。
import { db, getSetting } from './db.js'
import { configValue } from './config.js'
import { VIDEO_POLICY_VERSION } from './video-profile.js'
import { signature } from './video-checkpoints.js'
import { videoReferenced, originalReady } from './video-publication.js'

export const MiB = 1024 ** 2
export const CHUNK_BYTES = 8 * MiB
export const RETENTION_MS = 24 * 60 * 60 * 1000
export const ACTIVE = new Set(['receiving', 'queued', 'compressing', 'saving', 'comparing'])
export const KEEP_ORIGINAL_MESSAGE = '已按你的选择保留原文件，后台压缩已停止'
export const TYPES = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-m4v': '.mp4' }
function numberConfig(key, fallback, min, max) {
  const value = Number(configValue(key, fallback))
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${key} 配置应为 ${min}–${max} 的整数`)
  return value
}
export const MAX_BYTES = numberConfig('media.maxVideoBytes', 2 * 1024 * MiB, 1, Number.MAX_SAFE_INTEGER)
export const MAX_JOBS = numberConfig('media.videoMaxJobs', 8, 1, 32)
export const settings = () => ({ enabled: getSetting('video_compress_enabled', String(configValue('media.videoCompression', true))) === 'true', version: VIDEO_POLICY_VERSION })
export const fail = (message, status = 400) => Object.assign(new Error(message), { status })
export function transaction(work) {
  db.exec('BEGIN')
  try { const result = work(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
}
export function referenced(name) {
  return Boolean(name && db.prepare('SELECT 1 FROM images WHERE filename = ? OR motion_filename = ? OR poster_filename = ? LIMIT 1').get(name, name, name))
}
export function draftActive(job) {
  return !job.draftId || Boolean(db.prepare("SELECT 1 FROM drafts WHERE id = ? AND user_id = ? AND status = 'active'").get(job.draftId, job.userId))
}
export function assertActive(job) {
  job.controller.signal.throwIfAborted()
  if (!draftActive(job) && !videoReferenced(job)) throw fail('草稿已结束且视频未被动态采用', 409)
}
export function selectionReady(job) { return ['done', 'failed'].includes(job.status) || (job.retryable && job.phase === 'waiting') }
function publicVariant(variant) {
  if (!variant) return null
  return { ...variant, url: `/uploads/${variant.filename}` }
}
export function view(job) {
  const now = job.finishedAt || Date.now()
  const variants = Object.fromEntries(Object.entries(job.variants || {}).map(([key, value]) => [key, publicVariant(value)]))
  const result = { uploadId: job.id, status: job.status, phase: job.phase || job.status, received: job.received, originalSize: job.received, total: job.total,
    size: job.size || 0, duration: job.duration || null, budgetBytes: job.profile?.budgetBytes || job.budgetBytes || 0,
    profile: job.profile || null, encoder: job.encoder?.name || '', passthrough: job.passthrough || '',
    progress: job.progress || 0, completedSegments: job.completedSegments || 0, segmentCount: job.segmentCount || 0,
    currentSegment: job.currentSegment || 0, completedSeconds: job.completedSeconds || 0,
    message: job.message || '', backend: job.backend, name: job.name || '', needsPoster: job.needsPoster,
    livePhoto: Boolean(job.livePhoto), originalReady: originalReady(job),
    compressionPending: Boolean(originalReady(job) && job.settings?.enabled && !job.keepOriginal && ACTIVE.has(job.status) && !job.retryable),
    keepOriginal: Boolean(job.keepOriginal),
    clientUploadId: job.clientUploadId || '', fingerprint: job.identity?.fingerprint || '', expiresAt: job.expiresAt,
    variants, versions: variants, comparison: job.comparison || null, recommendedVariant: job.recommendedVariant || '', selectedVariant: job.selectedVariant || '',
    selectionSource: job.selectionSource || 'auto', selectionUpdatedAt: job.selectionUpdatedAt || 0,
    canSelect: originalReady(job) && draftActive(job) && !videoReferenced(job), fallbackAvailable: originalReady(job) && (job.status === 'failed' || Boolean(job.retryable)),
    createdAt: job.createdAt, queuedAt: job.queuedAt || null, startedAt: job.startedAt || null, finishedAt: job.finishedAt || null,
    elapsedMs: (job.processingMs || 0) + (job.attemptStartedAt ? Date.now() - job.attemptStartedAt : 0),
    totalElapsedMs: Math.max(0, now - job.createdAt), phaseElapsedMs: { ...(job.timings || {}), ...(job.phaseStartedAt ? { [job.phase]: (job.timings?.[job.phase] || 0) + Date.now() - job.phaseStartedAt } : {}) },
    estimatedRemainingMs: ['compressing', 'remuxing'].includes(job.phase) ? job.estimatedRemainingMs ?? null : null,
    retryable: Boolean(job.retryable), error: job.error || '' }
  const selected = job.variants?.[job.selectedVariant]
  if (selected?.filename || (job.status === 'done' && job.filename)) Object.assign(result, { filename: selected?.filename || job.filename, url: `/uploads/${selected?.filename || job.filename}`, poster: job.poster || '', codec: selected?.codec || job.codec || '' })
  return result
}
export function persistJob(job) {
  const snapshot = { ...job }
  for (const key of ['controller', 'compressionController', 'runPromise', 'cleanupPromise', 'receivingPromise', 'initializing', 'source', 'directory', 'capability', 'busy', 'attemptStartedAt', 'phaseStartedAt', 'generation']) delete snapshot[key]
  snapshot.processingMs = view(job).elapsedMs
  snapshot.timings = view(job).phaseElapsedMs
  db.prepare(`INSERT INTO video_jobs (id, user_id, draft_id, status, snapshot, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, snapshot = excluded.snapshot, updated_at = excluded.updated_at`)
    .run(job.id, job.userId, job.draftId, job.status, JSON.stringify(snapshot), job.createdAt, Date.now())
}

export function validateIdentity(body) {
  if (!body.fingerprint && !body.hashes) return null
  const hashes = body.hashes
  if (!Array.isArray(hashes) || hashes.length !== Math.ceil(body.size / CHUNK_BYTES) || hashes.length > Math.ceil(MAX_BYTES / CHUNK_BYTES)
    || hashes.some((hash) => !/^[a-f0-9]{64}$/.test(hash)) || body.chunkBytes !== CHUNK_BYTES) throw fail('文件分片指纹无效')
  const identity = { size: body.size, chunkBytes: CHUNK_BYTES, hashes }
  const fingerprint = signature(identity)
  if (body.fingerprint !== fingerprint) throw fail('文件身份校验失败')
  return { ...identity, fingerprint }
}
export function applySelection(job, variant) {
  const selected = job.variants?.[variant]
  if (!selected || selected.available === false) throw fail('此视频版本不可用', 409)
  job.selectedVariant = variant
  Object.assign(job, { filename: selected.filename, storagePath: selected.storagePath, size: selected.size, codec: selected.codec || '', duration: selected.duration || job.duration })
}
export function compareVersions(job) {
  const original = job.variants.original, compressed = job.variants.compressed
  const savingBytes = compressed ? original.size - compressed.size : 0
  const savingPercent = compressed ? savingBytes / original.size * 100 : 0
  job.recommendedVariant = compressed && (savingBytes > 0 || !original.playbackCompatible) ? 'compressed' : 'original'
  const reason = job.keepOriginal && !compressed ? KEEP_ORIGINAL_MESSAGE
    : !compressed ? (job.passthrough === 'source' ? '原文件已符合目标，无需生成重复版本' : '保留已保存的原文件')
    : !original.playbackCompatible ? '原文件的播放格式需要转换，推荐经过验证的 MP4 版本'
      : savingBytes > 0 ? '压缩版本经过验证且体积更小' : '原文件适合播放且体积更小或相同'
  const changes = []
  if (compressed) {
    if (compressed.lossy) changes.push('经过有损编码；没有计算客观画质评分')
    if (original.hdr && !compressed.hdr) changes.push('HDR 转换为 SDR，色彩与亮度范围发生变化')
    if (original.width !== compressed.width || original.height !== compressed.height) changes.push('奇数尺寸补齐为偶数')
    if (Math.abs(original.rate - compressed.rate) > .1) changes.push(`帧率 ${original.rate.toFixed(2)} → ${compressed.rate.toFixed(2)}fps`)
    if (original.bitDepth !== compressed.bitDepth) changes.push(`编码位深 ${original.bitDepth} → ${compressed.bitDepth}bit；位深增加不代表细节恢复`)
    if (!compressed.lossy) changes.push('仅优化封装，视频码流未重新编码')
    if (compressed.size > (job.profile?.budgetBytes || Infinity) * 1.05) changes.push('实际体积超过参考预算')
  }
  job.comparison = { original, compressed: compressed || null, savingBytes, savingPercent,
    compressionRatio: compressed ? compressed.size / original.size : null, qualityScore: null, changes, reason }
  applySelection(job, job.selectionSource === 'user' && job.variants[job.selectedVariant] ? job.selectedVariant : job.recommendedVariant)
  job.message = reason
}
