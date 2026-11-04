// 草稿身份与持久化格式：草稿 ID、预览地址，以及媒体条目与 localStorage 记录之间的双向映射。
// 字段名与既有 localStorage 格式保持一致，旧草稿可直接恢复。

export const newDraftId = () =>
  globalThis.crypto?.randomUUID?.() || `draft-${Date.now()}-${Math.random().toString(16).slice(2)}`

const draftIdKey = (userId) => `compose-draft-id:${location.origin}:${userId}`

export function draftIdFor(userId, post) {
  if (post) return `post-${post.id}`
  const key = draftIdKey(userId)
  try {
    let id = localStorage.getItem(key)
    if (!id) {
      id = newDraftId()
      localStorage.setItem(key, id)
    }
    return id
  } catch {
    return newDraftId()
  }
}

// 发布或丢弃后让下次打开使用新草稿；存储被浏览器拒绝不影响已完成的远端操作。
export function forgetDraftId(userId) {
  try {
    localStorage.removeItem(draftIdKey(userId))
  } catch {
    /* 存储拒绝不改变发布/丢弃结果。 */
  }
}

export const preview = (draftId, name) =>
  name ? `/api/drafts/${encodeURIComponent(draftId)}/preview/${encodeURIComponent(name)}` : ''

export function serializeFile(file) {
  return {
    id: file._id,
    name: file.name || '',
    type: file.type || '',
    status: file._status,
    filename: file._name || '',
    jobId: file._jobId || '',
    kind: file._kind || 'image',
    poster: file._poster || '',
    duration: file._duration || null,
    originalReady: Boolean(file._originalReady),
    motion: file._motion?._name || '',
    motionStatus: file._motion?._status || '',
    videoJobId: file._videoJobId || '',
    videoResult: file._videoResult || null,
    clientUploadId: file._clientUploadId || '',
    fingerprint: file._fingerprint || '',
    motionJobId: file._motion?._videoJobId || '',
    motionOriginalReady: Boolean(file._motion?._originalReady),
    motionResult: file._motion?._videoResult || null,
    motionClientUploadId: file._motion?._clientUploadId || '',
    motionFingerprint: file._motion?._fingerprint || '',
    source: file._source || null,
    warnings: file._warnings || [],
    needsReview: Boolean(file._needsReview),
    motionName: file._motion?.name || '',
    error: file._errMsg || '',
    cacheError: file._cacheError || '',
    readError: Boolean(file._readError),
  }
}

// 由持久化记录重建媒体条目（含实况配对子项）；远端任务对账与原件续传由发布器服务继续处理。
export function restoreFile(entry, draftId) {
  const kind = entry.kind || 'image'
  const item = {
    _id: entry.id || newDraftId(),
    name: entry.name || '',
    type: entry.type || '',
    _kind: kind,
    _name: entry.filename || '',
    _status: entry.filename ? 'done' : 'error',
    _jobId: entry.jobId || '',
    _url: preview(draftId, kind === 'video' ? entry.poster : entry.filename),
    _poster: entry.poster || '',
    _duration: entry.duration,
    _videoJobId: entry.videoJobId || '',
    _videoResult: entry.videoResult || null,
    _clientUploadId: entry.clientUploadId || '',
    _fingerprint: entry.fingerprint || '',
    _source: entry.source || null,
    _warnings: entry.warnings || [],
    _originalReady: Boolean(entry.originalReady),
    _needsReview: Boolean(entry.needsReview),
    _errMsg: entry.error || (entry.filename ? '' : '请重新选择原件继续处理'),
    _cacheError: entry.cacheError || '',
    _readError: Boolean(entry.readError),
  }
  if (entry.motion || entry.motionJobId || entry.motionStatus)
    item._motion = {
      _id: newDraftId(),
      _parent: item,
      name: entry.motionName || '实况视频',
      _name: entry.motion || '',
      _status: entry.motion ? 'done' : 'error',
      _videoJobId: entry.motionJobId || '',
      _videoResult: entry.motionResult || null,
      _originalReady: Boolean(entry.motionOriginalReady),
      _clientUploadId: entry.motionClientUploadId || '',
      _fingerprint: entry.motionFingerprint || '',
    }
  return item
}
