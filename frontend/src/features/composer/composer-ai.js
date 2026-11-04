import { streamSse } from '../../native/utils.js'
import { newDraftId } from './composer-draft.js'

export const activeImage = (task) => task && ['queued', 'running', 'uploading'].includes(task.status)

// 发布器的 AI 能力：AI 优化（流式对照）与 AI 配图（任务轮询/采用/取消）。
// 与发布器共享同一个 state 对象和 emit/fail，自身只持有计时器与请求控制器。
export function createComposerAi({ state, emit, fail, request, draftId, ready, isDisposed, onNotice }) {
  const encode = encodeURIComponent
  let imageTimer, polishController, polishTimer

  async function refreshImage() {
    clearTimeout(imageTimer)
    const id = state.imageJobId
    if (!id || isDisposed()) return
    try {
      const result = await request(`/api/image-jobs/${encode(id)}`)
      if (isDisposed() || state.imageJobId !== id) return
      state.imageTask = result.task
      emit()
    } catch (error) {
      fail(error)
    }
    if (!isDisposed() && activeImage(state.imageTask)) imageTimer = setTimeout(refreshImage, 3000)
  }
  async function imageAction(kind) {
    if (isDisposed() || state.imageBusy || state.busy) return
    if (kind === 'use') {
      const task = state.imageTask
      if (task?.status === 'succeeded' && !state.files.some((file) => file._jobId === task.id))
        state.files.push({
          _id: newDraftId(),
          _jobId: task.id,
          _name: task.filename,
          _url: task.previewUrl,
          _status: 'done',
          _kind: 'image',
          name: 'AI 配图',
          type: task.mime || 'image/png',
        })
      emit()
      return
    }
    if (kind === 'start' && !state.content.trim()) {
      fail(new Error('先写点内容再生成配图'))
      return
    }
    state.imageBusy = true
    state.error = ''
    emit(false)
    try {
      await ready()
      const id = state.imageJobId
      const url =
        kind === 'start'
          ? '/api/image-jobs'
          : `/api/image-jobs/${encode(id)}${kind === 'retry' ? '/retry' : ''}`
      const result = await request(url, {
        method: kind === 'cancel' ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: kind === 'start' ? JSON.stringify({ draftId, text: state.content.trim() }) : undefined,
      })
      if (isDisposed()) {
        if (result.task?.id) await request(`/api/image-jobs/${encode(result.task.id)}`, { method: 'DELETE' })
        return
      }
      state.imageJobId = result.task?.id || id
      state.imageTask = result.task || state.imageTask
      await refreshImage()
    } catch (error) {
      fail(error)
    } finally {
      state.imageBusy = false
      emit()
    }
  }
  function closePolish() {
    polishController?.abort()
    clearInterval(polishTimer)
    state.polish.open = false
    state.polish.running = false
    emit(false)
  }
  async function polish() {
    if (state.polish.running || isDisposed()) return
    const text = state.content.trim()
    if (!text) {
      fail(new Error('先写点内容再优化'))
      return
    }
    const current = new AbortController()
    polishController = current
    state.error = ''
    state.polish = { open: true, running: true, origin: text, result: '', status: '思考中…0s' }
    emit(false)
    const started = Date.now()
    let thinking = 0,
      gotContent = false
    const tick = () => {
      if (!gotContent) {
        state.polish.status = thinking
          ? `思考中…（${thinking} 字）`
          : `思考中…${Math.floor((Date.now() - started) / 1000)}s`
        emit(false)
      }
    }
    polishTimer = setInterval(tick, 500)
    try {
      await streamSse(
        '/api/llm/polish',
        { text },
        (event) => {
          if (current.signal.aborted || isDisposed()) return
          if (event.reasoning) {
            thinking += event.reasoning.length
            tick()
          }
          if (event.delta) {
            gotContent = true
            state.polish.result += event.delta
            state.polish.status = '生成中…'
            emit(false)
          }
        },
        current.signal,
      )
      state.polish.status = state.polish.result.trim() ? '已完成，可对照后决定是否采用' : 'AI 未返回有效结果'
    } catch (error) {
      if (!current.signal.aborted) {
        if (error.code === 'LLM_NOT_CONFIGURED') location.hash = '#/settings/ai'
        fail(error)
      }
    } finally {
      if (polishController === current) {
        clearInterval(polishTimer)
        polishController = null
        state.polish.running = false
        emit(false)
      }
    }
  }
  function adoptPolish() {
    if (!state.polish.running && state.polish.result.trim()) {
      state.content = state.polish.result.trim()
      closePolish()
      emit()
    }
  }
  // 卸载只停本地计时与请求；未发布且未采用的配图任务交还服务端回收。
  function dispose({ finished }) {
    clearTimeout(imageTimer)
    clearInterval(polishTimer)
    polishController?.abort()
    if (!finished && state.imageJobId && !state.files.some((file) => file._jobId === state.imageJobId))
      void request(`/api/image-jobs/${encode(state.imageJobId)}`, { method: 'DELETE' }).catch((error) =>
        onNotice(`取消未采用的配图失败：${error.message}`),
      )
  }
  return { refreshImage, imageAction, polish, closePolish, adoptPolish, dispose }
}
