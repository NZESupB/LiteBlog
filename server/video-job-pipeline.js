// 单个视频任务的处理管线：原件验证与保存、封面、压缩/封装、版本对比与晋级、失败分类。
// 任务注册表与工具探测结果由调用方以 runtime 提供：{ tools: () => Promise<capability>, stopping: () => boolean }。
import { stat } from 'node:fs/promises'
import { db } from './db.js'
import { releaseMediaName } from './storage.js'
import { MAX_FRAME_RATE, videoProfile } from './video-profile.js'
import { FFMPEG, command, baseOptions, inputOptions } from './video-encoder.js'
import { artifact, signature, hashFile, nextGeneration } from './video-checkpoints.js'
import { probe, metrics, compatible, directContainer, hdrType, remuxVideo, encodeVideo } from './video-processing.js'
import { videoReferenced, originalReady, promotePublishedVideo } from './video-publication.js'
import { ACTIVE, RETENTION_MS, TYPES, assertActive, draftActive, persistJob, applySelection, compareVersions, transaction } from './video-job-state.js'
import { filename, verifySource, faststart, saveOutput, discardSavedOutput, registerMedia, registerPending, cleanTemp, cleanStored } from './video-job-files.js'

function setPhase(job, phase) {
  assertActive(job)
  const now = Date.now()
  if (job.phaseStartedAt) job.timings[job.phase] = (job.timings[job.phase] || 0) + now - job.phaseStartedAt
  job.phase = phase; job.phaseStartedAt = now
  if (!['compressing', 'remuxing'].includes(phase)) job.estimatedRemainingMs = null
  job.expiresAt = now + RETENTION_MS; persistJob(job)
}

// 压缩期的异步操作共用同一停止信号：用户保留原文件只中断压缩，不把任务判成取消。
// 控制器在压缩的第一次异步操作前就建立，探测在途时选择原文件也能立即生效。
const workSignal = (job) => {
  job.compressionController ||= new AbortController()
  return AbortSignal.any([job.controller.signal, job.compressionController.signal])
}
// 用户明确保留原文件后压缩没有继续的意义：中断编码、丢弃检查点，任务以「仅原文件」结束。
// 管线中断、select 请求与启动恢复都会调用，因此保持幂等：只在仍处理中时改状态，清理始终执行。
export async function finalizeKeepOriginal(job) {
  if (!originalReady(job)) return
  if (ACTIVE.has(job.status)) {
    transaction(() => {
      if (job.phaseStartedAt) { job.timings[job.phase] = (job.timings[job.phase] || 0) + Date.now() - job.phaseStartedAt; job.phaseStartedAt = null }
      job.error = ''; job.retryable = false; job.estimatedRemainingMs = null
      compareVersions(job)
      job.status = job.phase = 'done'; job.progress = 100; job.finishedAt ||= Date.now()
      persistJob(job)
    })
  }
  db.prepare('DELETE FROM video_artifacts WHERE job_id = ?').run(job.id)
  await cleanTemp(job)
}
async function ensureOriginal(job, sourceHash) {
  job.variants ||= {}
  job.originalFilename ||= filename(TYPES[job.contentType], job.storageTime)
  job.status = 'saving'; setPhase(job, 'saving_original')
  const storagePath = await saveOutput(job, job.originalFilename, job.source, job.contentType, sourceHash)
  registerMedia(() => {
    registerPending(job, job.originalFilename, sourceHash, storagePath)
    job.variants.original ||= { filename: job.originalFilename, storagePath, backend: job.backend, size: job.received, hash: sourceHash, available: true }
    job.originalSavedAt ||= Date.now()
    persistJob(job)
  })
}
export async function processJob(job, runtime, prepareOnly = false) {
  job.attemptStartedAt = Date.now(); job.startedAt ||= job.attemptStartedAt; job.finishedAt = null
  job.error = ''; job.retryable = false; job.encodingSpeed = null; job.estimatedRemainingMs = null
  nextGeneration(job)
  // 每次尝试都用新的压缩信号：停压后重试不会被上一次已中断的控制器挡住。
  job.compressionController = new AbortController()
  const phase = (value) => setPhase(job, value)
  const run = async (args, segment) => {
    let buffer = ''
    await command(FFMPEG, args, { signal: workSignal(job), timeout: segment ? 0 : 30 * 60 * 1000, idleTimeout: segment ? 10 * 60 * 1000 : 0,
      onOutput(chunk) {
        buffer += chunk; const lines = buffer.split('\n'); buffer = lines.pop() || ''
        for (const line of lines) {
          if (line.startsWith('out_time_us=')) {
            const seconds = Math.max(0, Number(line.slice(12)) / 1e6)
            job.processedSeconds = (segment?.offset || 0) + Math.min(segment?.duration || job.duration, seconds)
            job.progress = Math.min(99, job.processedSeconds / job.duration * 100)
          }
          if (line.startsWith('speed=')) {
            const speed = Number(line.slice(6).trim().replace(/x$/, ''))
            if (speed > 0) job.encodingSpeed = job.encodingSpeed ? job.encodingSpeed * .7 + speed * .3 : speed
          }
          if (job.encodingSpeed > 0) job.estimatedRemainingMs = Math.max(0, (job.duration - job.processedSeconds) / job.encodingSpeed * 1000)
          if (line.startsWith('progress=') && Date.now() - (job.lastPersistAt || 0) > 1000) { job.lastPersistAt = Date.now(); persistJob(job) }
        }
      } })
  }
  try {
    assertActive(job)
    let sourceHash = job.sourceHash
    let info
    if (!originalReady(job)) {
      phase('verifying_source')
      await verifySource(job)
      sourceHash = await hashFile(job.source, { signal: job.controller.signal })
      if (job.sourceHash && job.sourceHash !== sourceHash) throw new Error('原件内容已改变，无法恢复')
      job.sourceHash = sourceHash
      await ensureOriginal(job, sourceHash)
      phase('probing')
      info = await probe(job.source, job.controller.signal)
      job.duration = info.duration; job.profile ||= videoProfile(info); job.encoder ||= (await runtime.tools()).encoder
      const original = job.variants.original
      Object.assign(original, metrics(info, job.received), { lossy: false })
      const mp4 = /^(?:iso[0-9a-z]|mp4[12]|M4V |avc1|MSNV)/.test(info.format.tags?.major_brand || '')
      original.playbackCompatible = mp4 && ['h264', 'hevc'].includes(info.video.codec_name)
        && (info.video.codec_name !== 'hevc' || info.video.codec_tag_string === 'hvc1')
        && ['yuv420p', 'yuvj420p', 'yuv420p10le'].includes(info.video.pix_fmt) && !original.hdr
        && (info.video.codec_name !== 'h264' || original.bitDepth === 8) && info.rate <= MAX_FRAME_RATE && info.rotation === 0
        && info.audio.length <= 1 && info.audio.every((stream) => stream.codec_name === 'aac' && stream.channels <= 2)
        && await faststart(job.source)
      original.compatibilityNote = original.playbackCompatible ? '容器与音视频格式符合本站播放规则；HEVC 仍取决于设备解码支持' : '原件不符合本站目标播放规则，保留时需自行确认设备支持'
      if (job.needsPoster) {
        phase('poster')
        const poster = await artifact(job, 'poster.jpg', signature({ source: sourceHash }),
          (file) => run([...baseOptions, ...inputOptions, '-ss', String(Math.min(.1, info.duration / 10)), '-i', job.source, '-map', `0:${info.video.index}`, '-frames:v', '1',
            '-vf', 'scale=1280:1280:force_original_aspect_ratio=decrease', '-threads', String(job.encoder.threads), file]), async (file) => ({ size: (await stat(file)).size }))
        job.poster ||= filename('.jpg', job.storageTime)
        job.posterStoragePath = await saveOutput(job, job.poster, poster.path, 'image/jpeg', poster.hash)
        registerMedia(() => { registerPending(job, job.poster, poster.hash, job.posterStoragePath); persistJob(job) })
      }
      assertActive(job)
      job.originalReady = true
      applySelection(job, 'original')
      job.message = job.settings.enabled ? '原件已保存，可以发布；压缩在后台继续' : '原件已保存，可以发布'
      job.status = 'queued'; phase('compression_queued')
    }
    if (prepareOnly) return
    // 用户在原件就绪后选择保留原文件：不再起压缩，直接按「仅原文件」收尾。
    if (job.keepOriginal) { await finalizeKeepOriginal(job); return }
    // 探测也跟随停止信号；返回后再复核一次，避免探测在途时的选择被后续流程覆盖。
    info ||= await probe(job.source, workSignal(job))
    if (job.keepOriginal) { await finalizeKeepOriginal(job); return }
    let output = null
    if (job.settings.enabled) {
      job.status = 'compressing'; phase('planning')
      hdrType(info)
      if (compatible(info, job.received, job.profile.budgetBytes)) {
        if (directContainer(info) && await faststart(job.source)) job.passthrough = 'source'
        else { phase('remuxing'); output = await remuxVideo(job, info, run); job.passthrough = 'remux' }
      } else { output = await encodeVideo(job, info, phase, run); job.passthrough = '' }
    } else job.passthrough = 'disabled'
    if (output) {
      job.compressedFilename ||= filename('.mp4', job.storageTime)
      job.status = 'saving'; phase('saving_compressed')
      const storagePath = await saveOutput(job, job.compressedFilename, output.path, 'video/mp4', output.hash, workSignal(job))
      // 保存在途时用户可能已选择只保留原文件：回收刚保存的产物，不登记压缩版。
      if (job.keepOriginal) { await discardSavedOutput(job, job.compressedFilename); await finalizeKeepOriginal(job); return }
      registerMedia(() => {
        registerPending(job, job.compressedFilename, output.hash, storagePath)
        job.variants.compressed = { ...metrics(output.metadata, output.size), filename: job.compressedFilename, storagePath, backend: job.backend,
          hash: output.hash, available: true, lossy: job.passthrough !== 'remux', playbackCompatible: true,
          compatibilityNote: '验证为 HEVC/hvc1 MP4；仍需要设备支持 HEVC 解码' }
        persistJob(job)
      })
    }
    job.status = 'comparing'; phase('comparing')
    try { transaction(() => {
      compareVersions(job)
      promotePublishedVideo(job)
      if (job.phaseStartedAt) { job.timings[job.phase] = (job.timings[job.phase] || 0) + Date.now() - job.phaseStartedAt; job.phaseStartedAt = null }
      job.status = job.phase = 'done'; job.progress = 100; job.finishedAt = Date.now(); persistJob(job)
    }) } catch (error) { job.status = 'saving'; job.phase = 'registering'; job.finishedAt = null; error.retryable = true; throw error }
    await cleanTemp(job)
    if (videoReferenced(job)) await cleanStored(job)
  } catch (error) {
    if (job.phaseStartedAt) { job.timings[job.phase] = (job.timings[job.phase] || 0) + Date.now() - job.phaseStartedAt; job.phaseStartedAt = null }
    if (job.status === 'done') console.warn(`视频已完成，暂存清理待下次启动：${error.message}`)
    else if (runtime.stopping() && job.controller.signal.aborted) { job.status = 'queued'; job.phase = 'queued'; job.error = ''; job.retryable = false }
    else if (job.controller.signal.aborted) { job.status = job.phase = 'cancelled'; job.error = '' }
    else if (job.keepOriginal) { if (job.compressedFilename) await discardSavedOutput(job, job.compressedFilename); await finalizeKeepOriginal(job) }
    else if (!draftActive(job) && !videoReferenced(job)) {
      job.status = job.phase = 'cancelled'; job.error = ''; job.retryable = false
      await cleanStored(job); await cleanTemp(job)
      db.prepare('DELETE FROM video_artifacts WHERE job_id = ?').run(job.id)
    } else if (error.retryable || ['ENOSPC', 'EIO', 'EBUSY', 'ECONNRESET', 'ETIMEDOUT'].includes(error.code)) {
      job.phase = 'waiting'; job.error = error.message; job.retryable = true; job.estimatedRemainingMs = null
    } else {
      job.status = job.phase = 'failed'; job.error = error.message; job.finishedAt = Date.now()
      if (originalReady(job)) { job.fallbackAvailable = true; compareVersions(job); job.message = `压缩未完成，原件已保存：${error.message}` }
      console.warn(`视频任务 ${job.id} 失败：${error.message}`)
    }
  } finally {
    job.processingMs += Date.now() - job.attemptStartedAt; job.attemptStartedAt = null
    if (job.phaseStartedAt) { job.timings[job.phase] = (job.timings[job.phase] || 0) + Date.now() - job.phaseStartedAt; job.phaseStartedAt = null }
    for (const name of [job.originalFilename, job.compressedFilename, job.poster]) releaseMediaName(name)
    job.expiresAt = Date.now() + RETENTION_MS; persistJob(job)
  }
}
