import { formatBytes } from '../../native/utils.js'
import { formatVideoElapsed } from '../../native/video-upload.js'

const labels = {
  hashing: '校验原文件',
  connection: '等待网络恢复',
  receiving: '接收原文件',
  queued: '原件已接收，等待处理',
  verifying_source: '验证原文件',
  saving_original: '保存原文件',
  probing: '读取视频信息',
  compression_queued: '后台压缩排队中',
  planning: '建立检查点',
  audio: '处理音轨',
  merging: '合并视频',
  comparing: '对比两份版本',
  saving_compressed: '保存压缩版本',
  compressing: '压缩中',
  remuxing: '优化视频封装',
  validating: '校验压缩结果',
  poster: '生成视频封面',
  registering: '登记视频结果',
  saving: '保存中',
  waiting: '处理已暂停',
}

// 媒体缩略图下方的进度文案；只读条目状态，不参与业务流程。
export function uploadProgressText(item) {
  const progress = item._progress || item._videoResult
  if (progress && labels[progress.phase]) {
    if (['compressing', 'remuxing'].includes(progress.phase))
      return `${labels[progress.phase]} ${Math.floor(progress.progress || 0)}% · ${Number.isFinite(progress.estimatedRemainingMs) ? `预计剩余约 ${formatVideoElapsed(progress.estimatedRemainingMs)}` : '预计时间计算中…'}`
    return labels[progress.phase]
  }
  if (item._originalReady) return '后台处理中'
  if (progress?.total > 0) return `上传中 ${formatBytes(progress.loaded ?? progress.received ?? 0)} / ${formatBytes(progress.total)}`
  return item._status === 'processing' ? '处理中' : '上传中'
}
