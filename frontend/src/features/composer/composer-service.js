import { api } from '../../lib/api'
import { createDraftStorage } from '../../native/features/composer/draft-storage.js'
import { normalizeMediaFiles } from '../../native/live-photo.js'
import { isVideoFile, materializePickedFile, readVideoPoster } from '../../native/media.js'
import { uploadVideo, waitForVideoUpload, cancelVideoUpload, retryVideoUpload, selectVideoVariant } from '../../native/video-upload.js'
import { prepareImage } from './image-processing.js'
import { newDraftId, forgetDraftId, preview, serializeFile, restoreFile } from './composer-draft.js'
import { createComposerAi, activeImage } from './composer-ai.js'

// 兼容既有导入路径：草稿 ID 与进度文案分别由 composer-draft.js / upload-progress.js 提供。
export { newDraftId, draftIdFor } from './composer-draft.js'
export { uploadProgressText } from './upload-progress.js'

const pendingStates = ['processing', 'uploading', 'selecting']
const maxConcurrentImages = 3
const failureDetail = (error) =>
  `${error.name && error.name !== 'Error' ? `${error.name}：` : ''}${error.message || error}`

// 只管理业务状态和资源，页面与 DOM 由 React 独占。卸载不代表丢弃远端草稿。
export function createComposerService({
  userId,
  post,
  draftId,
  onNotice = (_message) => {},
  onPublished = (_result) => {},
  request = api,
  storage: providedStorage = null,
}) {
  const listeners = new Set(),
    controllers = new Set(),
    videos = new Map()
  let disposed = false,
    finished = false,
    ready
  const storage =
    providedStorage ||
    createDraftStorage(
      () => userId,
      (saved) => {
        state.saved = saved
        emit(false)
      },
    )
  const saved = storage.readComposeState(draftId) || {}
  let state = {
    content: typeof saved.content === 'string' ? saved.content : post?.content || '',
    publicText: saved.publicText ?? Boolean(post?.public_text),
    publicImages: saved.publicImages ?? Boolean(post?.public_images),
    files: [],
    keep: (post?.images || []).filter((image) => !Array.isArray(saved.keep) || saved.keep.includes(image.id)),
    restoring: true,
    restoreError: '',
    error: '',
    cacheWarning: '',
    saved: true,
    busy: false,
    imageTask: null,
    imageBusy: false,
    imageJobId: saved.imageJobId || '',
    polish: { open: false, running: false, origin: '', result: '', status: '' },
  }
  let snapshot = { ...state }
  const encode = encodeURIComponent
  function emit(persist = true) {
    if (disposed) return
    if (persist) persistDraft()
    snapshot = { ...state, files: [...state.files], keep: [...state.keep], polish: { ...state.polish } }
    for (const listener of listeners) listener()
  }
  function serialize() {
    return {
      content: state.content,
      publicText: state.publicText,
      publicImages: state.publicImages,
      keep: state.keep.map((item) => item.id),
      imageJobId: state.imageJobId,
      files: state.files.filter((file) => !file._parsing).map(serializeFile),
    }
  }
  function persistDraft() {
    if (!disposed && !finished && !state.restoring && !state.restoreError)
      storage.saveComposeState(draftId, serialize())
  }
  const fail = (error) => {
    if (!disposed) {
      state.error = error.message || String(error)
      emit(false)
    } else onNotice(error.message || String(error))
  }
  const controller = () => {
    const current = new AbortController()
    controllers.add(current)
    return current
  }
  const ai = createComposerAi({
    state,
    emit,
    fail,
    request,
    draftId,
    ready: () => ready,
    isDisposed: () => disposed,
    onNotice,
  })
  async function removeCached(id) {
    try {
      await storage.removeDraftFile(draftId, id)
    } catch (error) {
      fail(new Error(`浏览器草稿缓存清理失败：${error.message}`))
    }
  }
  function applyVideo(item, result, needsPoster) {
    if (!result.filename || (item._videoResult?.selectionUpdatedAt || 0) > (result.selectionUpdatedAt || 0)) return
    item._originalReady = Boolean(result.originalReady || result.status === 'done')
    item._name = result.filename
    item._duration = result.duration
    item._videoResult = result
    if (needsPoster && result.poster) {
      revoke(item)
      item._poster = result.poster
      item._url = preview(draftId, result.poster)
    }
    item._status = 'done'
    item._progress = null
    item._needsFile = false
    item._canRetry = Boolean(result.retryable)
    item._errMsg = ''
  }
  function revoke(item) {
    for (const url of [item._url, item._posterUrl]) if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
    item._posterUrl = ''
  }
  async function runVideo(item, source, needsPoster) {
    if (disposed || item._removed || videos.has(item)) return
    const current = controller()
    videos.set(item, current)
    item._status = item._originalReady && item._name ? 'done' : 'uploading'
    item._needsFile = false
    item._canRetry = false
    item._errMsg = ''
    emit()
    let lastPaint = 0
    try {
      await ready
      current.signal.throwIfAborted()
      const options = {
        draftId,
        needsPoster,
        livePhoto: !needsPoster,
        signal: current.signal,
        uploadId: item._videoJobId || '',
        clientUploadId: item._clientUploadId || '',
        fingerprint: item._fingerprint || '',
        onState: (next) => {
          if (disposed || item._removed) return
          const identityChanged =
            (next.uploadId && next.uploadId !== item._videoJobId) ||
            (next.clientUploadId && next.clientUploadId !== item._clientUploadId) ||
            (next.fingerprint && next.fingerprint !== item._fingerprint)
          if (next.uploadId) item._videoJobId = next.uploadId
          if (next.clientUploadId) item._clientUploadId = next.clientUploadId
          if (next.fingerprint) item._fingerprint = next.fingerprint
          const currentSelection = (item._videoResult?.selectionUpdatedAt || 0) <= (next.selectionUpdatedAt || 0)
          if (currentSelection && !state.busy && item._status !== 'selecting' && !finished) {
            if (next.originalReady && next.filename && next.status !== 'cancelled') applyVideo(item, next, needsPoster)
            else if (next.variants?.original) item._videoResult = next
          }
          item._progress = { ...next, loaded: next.loaded ?? next.received ?? 0 }
          if (next.duration) item._duration = next.duration
          if (identityChanged) persistDraft()
          if (performance.now() - lastPaint >= 100) {
            lastPaint = performance.now()
            emit(false)
          }
        },
      }
      const result = source
        ? await uploadVideo(source, options)
        : await waitForVideoUpload(item._videoJobId, options)
      if (disposed || item._removed) return
      if (!state.busy && item._status !== 'selecting' && !finished) applyVideo(item, result, needsPoster)
      emit()
      if (item._parent?._cached && item._parent._status === 'done' && !item._parent._needsReview) await removeCached(item._parent._id)
      if (result.compressionPending) {
        try {
          const completed = await waitForVideoUpload(item._videoJobId, { ...options, waitForCompression: true })
          if (!disposed && !item._removed && !state.busy && !finished && item._status !== 'selecting') applyVideo(item, completed, needsPoster)
        } catch (error) {
          if (!disposed && !item._removed && error.name !== 'AbortError') {
            item._videoResult = { ...item._videoResult, compressionPending: false, error: error.message, retryable: Boolean(error.canRetry) }
            item._canRetry = Boolean(error.canRetry)
          }
        }
      }
    } catch (error) {
      if (!disposed && !item._removed && error.name !== 'AbortError') {
        if (item._originalReady && item._name) {
          item._videoResult = { ...item._videoResult, compressionPending: false, error: error.message }
        } else {
          item._status = 'error'
          item._errMsg = error.message || '视频处理失败'
          item._needsFile = Boolean(error.needsFile)
        }
        item._canRetry = Boolean(error.canRetry)
      }
    } finally {
      controllers.delete(current)
      videos.delete(item)
      if (!disposed && !item._removed) emit()
    }
  }
  const makeMotion = (parent, file) => ({
    _id: newDraftId(),
    name: file.name,
    _status: 'processing',
    _parent: parent,
    _file: file,
  })
  // 本地缓存只保障刷新恢复，不作为当前会话上传的前置条件。
  async function cacheOriginal(item, original) {
    if (item._cached || item._cachePending) return
    item._cachePending = true
    try {
      if (!(await storage.saveDraftFile(draftId, original))) throw new Error('浏览器未保存该媒体')
      item._cached = true
      item._cacheError = ''
    } catch (error) {
      item._cacheError = failureDetail(error)
    } finally {
      item._cachePending = false
      if (item._cached && (item._removed || finished || (item._status === 'done' && !item._needsReview && (!item._motion || item._motion._status === 'done'))))
        await removeCached(item._id)
      if (!disposed && !item._removed) emit()
    }
  }
  // 新选、草稿恢复和重试共用队列。原件先交给草稿缓存，解码和上传再排队。
  const imageQueue = []
  let activeImages = 0
  async function processImage(item) {
    if (disposed || item._removed) return
    item._kind = 'image'
    item._status = 'processing'
    const original = item instanceof Blob ? item : item._originalFile
    if (original instanceof Blob) {
      original._id = item._id
      void cacheOriginal(item, original)
    }
    if (activeImages < maxConcurrentImages) activeImages++
    else await new Promise((resolve) => imageQueue.push(resolve))
    try {
      if (!disposed && !item._removed) await uploadImage(item, original)
    } finally {
      const next = imageQueue.shift()
      if (next) next()
      else activeImages--
    }
  }
  async function uploadImage(item, original) {
    const current = controller()
    let phase = '原件读取'
    try {
      if (!(original instanceof Blob)) throw new Error('请重新选择原始照片继续处理')
      phase = '图片格式处理'
      const compressed = await prepareImage(item._uploadStill || original)
      if (disposed || item._removed) return
      revoke(item)
      item._url = URL.createObjectURL(compressed)
      item._status = 'uploading'
      emit()
      phase = '图片上传'
      await ready
      current.signal.throwIfAborted()
      const form = new FormData()
      form.append('image', compressed)
      form.append('draftId', draftId)
      const result = await request('/api/uploads', { method: 'POST', body: form, signal: current.signal })
      if (item._removed) {
        await request(`/api/uploads/${encode(result.filename)}`, { method: 'DELETE' })
        return
      }
      if (disposed) return
      item._name = result.filename
      item._status = 'done'
      item._errMsg = ''
      if (item._cached && !item._needsReview && (!item._motion || item._motion._status === 'done'))
        await removeCached(item._id)
    } catch (error) {
      if (!disposed && !item._removed) {
        item._status = 'error'
        item._errMsg = `${phase}失败：${failureDetail(error)}`
      }
    } finally {
      controllers.delete(current)
      if (!disposed && !item._removed) emit()
    }
  }
  async function processVideo(item) {
    try {
      const { duration, poster } = await readVideoPoster(item)
      if (disposed || item._removed) return
      item._duration = duration
      if (poster) item._url = item._posterUrl = URL.createObjectURL(poster)
    } catch {
      /* 浏览器无法解码时，交由服务端生成正式封面。 */
    }
    if (!disposed && !item._removed) await runVideo(item, item, true)
  }
  async function resumeMotion(parent, selected) {
    try {
      let motion = selected
      if (!isVideoFile(selected)) {
        const [group] = await normalizeMediaFiles([selected])
        if (!group?.motion) throw new Error('此原件没有可提取的完整实况视频')
        motion = group.motion
      }
      if (disposed || parent._removed || !parent._motion) return
      parent._motion._file = motion
      await runVideo(parent._motion, motion, false)
    } catch (error) {
      fail(error)
    }
  }
  async function restore() {
    const current = controller()
    try {
      ready = request('/api/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: draftId, postId: post?.id || null }),
        signal: current.signal,
      })
      await ready
      const remote = await request(`/api/drafts/${encode(draftId)}`, { signal: current.signal })
      if (disposed) return
      if (remote.draft?.status === 'published' && !post)
        throw new Error('这份草稿已发布，请丢弃本地副本后开始新的日常')
      const jobs = new Map((remote.videoJobs || []).map((job) => [job.uploadId, job]))
      for (const entry of Array.isArray(saved.files) ? saved.files : []) {
        const kind = entry.kind || 'image'
        const item = restoreFile(entry, draftId)
        state.files.push(item)
        for (const video of [kind === 'video' ? item : null, item._motion].filter(Boolean)) {
          if (video._readError) continue
          const job = jobs.get(video._videoJobId),
            poster = video === item
          if (job?.status === 'done' || (job?.originalReady && job?.filename)) applyVideo(video, job, poster)
          if (video._videoJobId && job?.status !== 'done' && (!video._name || job?.compressionPending)) void runVideo(video, null, poster)
          else if (!video._name) {
            video._needsFile = true
            video._status = 'error'
            video._errMsg = '选择原件续传'
          }
        }
      }
      const restored = new Set(state.files.flatMap((item) => [item._videoJobId, item._motion?._videoJobId]))
      for (const job of jobs.values()) {
        if (
          !job.needsPoster ||
          restored.has(job.uploadId) ||
          job.status === 'cancelled' ||
          state.keep.some((image) => image.url === `/uploads/${job.filename}`)
        )
          continue
        const item = {
          _id: newDraftId(),
          _kind: 'video',
          _videoJobId: job.uploadId,
          name: job.name || '视频',
          _status: 'uploading',
        }
        state.files.push(item)
        if (job.status === 'done' || (job.originalReady && job.filename)) applyVideo(item, job, true)
        if (job.status !== 'done' && (!job.originalReady || job.compressionPending)) void runVideo(item, null, true)
      }
      let blobs = []
      try {
        blobs = await storage.loadDraftFiles(draftId)
      } catch (error) {
        state.cacheWarning = `浏览器媒体缓存读取失败：${failureDetail(error)}。已保留远端草稿；未上传的原件请重新选择。`
      }
      for (const blob of blobs) {
        if (disposed) return
        const item = state.files.find((file) => file._id === blob._id)
        if (item) { item._cached = true; item._cacheError = '' }
        if (item?._name) {
          item._originalFile = blob
          if (item._motion?._needsFile && item._source?.pairing === 'embedded') void resumeMotion(item, blob)
          continue
        }
        const [group] = await normalizeMediaFiles([blob], { signal: current.signal })
        if (disposed) return
        const restoredItem = item || blob
        restoredItem._originalFile = blob
        restoredItem._cached = true
        restoredItem._cacheError = ''
        restoredItem._uploadStill = group.still
        restoredItem._source ||= group.source
        restoredItem._warnings ||= group.warnings
        restoredItem._needsReview ??= group.warnings.some((warning) => warning.blocking)
        if (!item) state.files.push(restoredItem)
        if (group.motion && !restoredItem._motion && restoredItem._source?.pairing !== 'static')
          restoredItem._motion = makeMotion(restoredItem, group.motion)
        void processImage(restoredItem)
        if (
          group.motion &&
          restoredItem._motion &&
          (!restoredItem._motion._videoJobId || restoredItem._motion._needsFile)
        )
          void runVideo(restoredItem._motion, group.motion, false)
      }
      if (state.imageJobId) void ai.refreshImage()
    } catch (error) {
      if (!disposed) state.restoreError = error.message || '媒体恢复失败'
    } finally {
      controllers.delete(current)
      if (!disposed) {
        state.restoring = false
        emit()
      }
    }
  }
  async function addFiles(picked) {
    if (!picked.length || disposed || state.busy || state.restoring || state.restoreError) return
    const current = controller(),
      placeholder = {
        _id: newDraftId(),
        name: `读取 ${picked.length} 个文件`,
        _parsing: true,
        _status: 'processing',
        _kind: 'image',
        _parseController: current,
      }
    const readable = [], failed = []
    state.files.push(placeholder)
    emit(false)
    try {
      for (const original of new Set(picked)) {
        try {
          const file = await materializePickedFile(original, { signal: current.signal })
          file._id = original._id || newDraftId()
          readable.push(file)
        } catch (error) {
          if (current.signal.aborted) throw error
          failed.push({
            _id: newDraftId(), name: original.name, type: original.type,
            _kind: isVideoFile(original) ? 'video' : 'image',
            _status: 'error', _readError: true, _errMsg: error.message,
          })
        }
        if (disposed || placeholder._removed) return
      }
      placeholder.name = `识别 ${readable.length} 个文件`
      emit(false)
      const groups = await normalizeMediaFiles(readable, { signal: current.signal })
      if (disposed || placeholder._removed) return
      state.files = state.files.filter((item) => item !== placeholder)
      state.files.push(...failed)
      for (const group of groups) {
        const item = group.original || group.video || group.still
        item._id ||= newDraftId()
        item._source = group.source
        item._warnings = group.warnings
        item._needsReview = group.kind !== 'video' && group.warnings.some((warning) => warning.blocking)
        item._status = 'processing'
        item._kind = group.video ? 'video' : 'image'
        item._uploadStill = group.still
        if (group.motion) item._motion = makeMotion(item, group.motion)
        state.files.push(item)
        if (group.video) void processVideo(item)
        else void processImage(item)
        if (group.motion) void runVideo(item._motion, group.motion, false)
      }
    } catch (error) {
      if (!disposed && !current.signal.aborted) {
        placeholder._status = 'error'
        placeholder._errMsg = `媒体识别失败：${failureDetail(error)}`
        fail(new Error(placeholder._errMsg))
      }
    } finally {
      controllers.delete(current)
      emit()
    }
  }
  async function remove(item) {
    if (state.busy || disposed) return
    if (state.keep.includes(item)) {
      state.keep = state.keep.filter((image) => image !== item)
      emit()
      return
    }
    item._removed = true
    item._parseController?.abort()
    const cleanup = []
    for (const video of [item, item._motion].filter(Boolean)) {
      video._removed = true
      videos.get(video)?.abort()
      if (video._videoJobId) cleanup.push(cancelVideoUpload(video._videoJobId))
      else if (video._name) cleanup.push(request(`/api/uploads/${encode(video._name)}`, { method: 'DELETE' }))
    }
    if (item._jobId) cleanup.push(request(`/api/image-jobs/${encode(item._jobId)}`, { method: 'DELETE' }))
    if (item._poster && !item._videoJobId)
      cleanup.push(request(`/api/uploads/${encode(item._poster)}`, { method: 'DELETE' }))
    revoke(item)
    state.files = state.files.filter((file) => file !== item)
    emit()
    if (item._cached) cleanup.push(removeCached(item._id))
    const results = await Promise.allSettled(cleanup)
    for (const result of results)
      if (result.status === 'rejected') fail(new Error(`媒体已移除，但清理失败：${result.reason.message}`))
  }
  async function keepStill(item) {
    if (disposed || state.busy || item._discarding) return
    const motion = item._motion
    item._discarding = true
    state.error = ''
    emit()
    try {
      if (motion) {
        motion._removed = true
        videos.get(motion)?.abort()
        if (motion._videoJobId) await cancelVideoUpload(motion._videoJobId)
        else if (motion._name) await request(`/api/uploads/${encode(motion._name)}`, { method: 'DELETE' })
      }
      if (disposed || item._removed) return
      item._motion = null
      item._needsReview = false
      item._source = { ...item._source, pairing: 'static' }
      item._warnings = [{ code: 'STATIC_ONLY', message: '已选择仅保留静态图', blocking: false }]
      if (item._cached) await removeCached(item._id)
    } catch (error) {
      if (motion) {
        motion._removed = false
        motion._status = 'error'
        motion._errMsg = error.message
      }
      fail(new Error(`仅保留静态图失败：${error.message}`))
    } finally {
      item._discarding = false
      emit()
    }
  }
  async function retryVideo(item, source, needsPoster) {
    if (source) return needsPoster ? runVideo(item, source, true) : resumeMotion(item._parent, source)
    try {
      if (item._canRetry) await retryVideoUpload(item._videoJobId)
      await runVideo(item, item._file || null, needsPoster)
    } catch (error) {
      fail(error)
    }
  }
  async function selectVariant(item, variant, needsPoster) {
    if (disposed || state.busy || item._status === 'selecting') return
    const previous = item._status
    item._status = 'selecting'
    emit()
    try {
      const result = await selectVideoVariant(item._videoJobId, variant)
      if (!disposed && !item._removed) applyVideo(item, result, needsPoster)
    } catch (error) {
      item._status = previous
      fail(error)
    } finally {
      emit()
    }
  }
  function publishGuard() {
    if (state.restoreError) return '恢复失败，请重新打开编辑器'
    if (state.busy) return '正在保存…'
    if (state.restoring) return '正在恢复草稿…'
    if (state.files.some((file) => file._status === 'error' || file._needsReview || file._discarding || file._motion?._status === 'error'))
      return '请处理失败或待确认的媒体'
    // 视频在原件就绪时即进入 done；后台压缩不再占用发布前置状态。
    if (state.files.some((file) => pendingStates.includes(file._status) || pendingStates.includes(file._motion?._status)))
      return '媒体处理中…'
    if (state.imageBusy || activeImage(state.imageTask)) return 'AI 配图处理中…'
    return ''
  }
  async function publish() {
    if (publishGuard() || disposed) return
    const content = state.content.trim()
    if (!content && !state.files.length && !state.keep.length) {
      fail(new Error('写点什么或传张图吧'))
      return
    }
    state.busy = true
    state.error = ''
    emit(false)
    try {
      await ready
      const body = {
        content,
        draftId,
        images: state.files.map((file) => ({
          filename: file._name,
          ...(file._motion?._name ? { motion: file._motion._name } : {}),
          ...(file._poster ? { poster: file._poster } : {}),
          ...(file._duration ? { duration: file._duration } : {}),
        })),
        publicText: state.publicText,
        publicImages: state.publicImages,
        ...(post ? { keep: state.keep.map((image) => image.id) } : {}),
      }
      const result = await request(post ? `/api/posts/${post.id}` : '/api/posts', {
        method: post ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      finished = true
      state.busy = false
      emit(false)
      storage.clearComposeState(draftId)
      if (!post) forgetDraftId(userId)
      onPublished(result)
      try {
        await storage.clearDraftFiles(draftId)
      } catch (error) {
        onNotice(`已发布，但浏览器草稿缓存清理失败：${error.message}`)
      }
    } catch (error) {
      fail(error)
    } finally {
      state.busy = false
      emit(false)
    }
  }
  async function discard() {
    if (state.busy || disposed) return false
    state.busy = true
    state.error = ''
    emit(false)
    try {
      await ready
      await request(`/api/drafts/${encode(draftId)}`, { method: 'DELETE' })
      finished = true
      storage.clearComposeState(draftId)
      forgetDraftId(userId)
      try {
        await storage.clearDraftFiles(draftId)
      } catch (error) {
        onNotice(`草稿已丢弃，但浏览器缓存清理失败：${error.message}`)
      }
      return true
    } catch (error) {
      fail(error)
      return false
    } finally {
      state.busy = false
      emit(false)
    }
  }
  function dispose() {
    if (disposed) return
    persistDraft()
    disposed = true
    window.removeEventListener('pagehide', persistDraft)
    ai.dispose({ finished })
    for (const current of controllers) current.abort()
    for (const item of state.files) revoke(item)
    controllers.clear()
    videos.clear()
    listeners.clear()
  }
  return {
    getState: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start() {
      window.addEventListener('pagehide', persistDraft)
      return restore()
    },
    dispose,
    set(field, value) {
      if (!disposed && !state.busy) {
        state[field] = value
        emit()
      }
    },
    addFiles,
    remove,
    keepStill,
    retryImage(item) {
      const pending = processImage(item)
      emit()
      return pending
    },
    retryVideo,
    selectVariant,
    imageAction: ai.imageAction,
    polish: ai.polish,
    closePolish: ai.closePolish,
    adoptPolish: ai.adoptPolish,
    publishGuard,
    publish,
    discard,
  }
}
