import type { Media } from '../../../lib/types'
import { errorMessage } from '../../../lib/types'
import { createRenderer } from './renderer.js'
import { photoPosition, type Layout } from './positions'
export type { Layout }
export type Scene = ReturnType<typeof createScene>

interface Actions {
  preview: (photos: Media[], index: number, source: HTMLCanvasElement) => void
  spinning: (value: boolean) => void
  failed: (count: number) => void
  fail: (message: string) => void
}

// createImageBitmap 无法中止。旧场景释放位图后才把名额交给新场景，避免重进时并行解码翻倍。
type Load = { signal: AbortSignal; run: () => Promise<void> }
const pending = new Set<Load>()
let workers = 0
async function loadNext() {
  workers++
  try {
    for (const task of pending) {
      pending.delete(task)
      if (!task.signal.aborted) await task.run()
    }
  } finally {
    workers--
  }
}

export function createScene(host: HTMLElement, actions: Actions) {
  const canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'group')
  const listeners = new AbortController()
  const { signal } = listeners
  const angles = { tree: 0, galaxy: 0 }
  let layout: Layout = 'tree'
  let photos: Media[] = []
  let batch = new AbortController()
  let frame = 0,
    last = 0,
    selected = -1
  let rotating = false
  let drag: { id: number; x: number; y: number; angle: number; moved: boolean } | null = null
  const failed = new Set<number>()
  const thumbnails = new Map<string, ImageBitmap>()
  let surface: HTMLCanvasElement | undefined
  let pendingTap = -1

  function requestDraw() {
    if (!frame && !document.hidden && !signal.aborted && photos.length) frame = requestAnimationFrame(draw)
  }
  function draw(time: number) {
    frame = 0
    if (rotating) {
      if (last) angles[layout] += Math.min(50, time - last) * 0.00018
      last = time
    }
    try {
      const uploading = view.draw(layout, angles[layout], selected)
      if (rotating || uploading) requestDraw()
    } catch (error) {
      actions.fail(`照片绘制失败。${errorMessage(error)}`)
    }
  }
  function spin(value: boolean) {
    if (rotating === value) return
    rotating = value
    last = 0
    actions.spinning(value)
    if (value) select(-1)
    requestDraw()
  }
  function select(index: number) {
    selected = index
    const label = index < 0 ? `共 ${photos.length} 张` : `第 ${index + 1} 张，共 ${photos.length} 张`
    canvas.setAttribute('aria-label', `${label}，左右方向键选择照片，回车预览`)
    canvas.style.cursor = index < 0 ? '' : 'pointer'
    requestDraw()
  }
  function preview(index: number) {
    if (!photos[index]) return
    spin(false)
    select(index)
    actions.preview(photos, index, canvas)
  }
  function cancelGesture() {
    drag = null
    pendingTap = -1
  }
  function listen() {
    document.addEventListener(
      'visibilitychange',
      () => {
        cancelGesture()
        last = 0
        cancelAnimationFrame(frame)
        frame = 0
        requestDraw()
      },
      { signal },
    )
    canvas.addEventListener('webglcontextlost', () => actions.fail('3D 渲染连接已中断，请重试或返回相册。'), {
      signal,
    })
    window.addEventListener(
      'pointerdown',
      (event) => {
        pendingTap = -1
        if (!event.isPrimary || drag) {
          drag = null
          return
        }
        if (event.target !== canvas || event.button !== 0) return
        canvas.setPointerCapture(event.pointerId)
        spin(false)
        drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          angle: angles[layout],
          moved: false,
        }
      },
      { signal, capture: true },
    )
    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (!drag) {
          if (event.pointerType === 'mouse' && !rotating) {
            const index = view.hit(event.clientX, event.clientY)
            if (index !== selected) select(index)
          }
          return
        }
        if (drag.id !== event.pointerId) return
        const dx = event.clientX - drag.x
        if (!drag.moved && Math.hypot(dx, event.clientY - drag.y) < 7) return
        if (!drag.moved && Math.abs(dx) < Math.abs(event.clientY - drag.y)) {
          drag = null
          return
        }
        drag.moved = true
        angles[layout] = drag.angle + (dx * 5) / Math.min(800, canvas.clientWidth)
        if (selected !== -1) select(-1)
        requestDraw()
      },
      { signal },
    )
    canvas.addEventListener(
      'pointerup',
      (event) => {
        if (drag?.id !== event.pointerId) return
        const tap = !drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 7
        drag = null
        // 触屏抬手之后浏览器还会合成 click。此时只记录命中，避免该次点击落在刚打开的灯箱背景上。
        if (tap) pendingTap = view.hit(event.clientX, event.clientY)
      },
      { signal },
    )
    canvas.addEventListener(
      'click',
      () => {
        const index = pendingTap
        pendingTap = -1
        if (index >= 0) preview(index)
      },
      { signal },
    )
    canvas.addEventListener('pointercancel', cancelGesture, { signal })
    canvas.addEventListener(
      'lostpointercapture',
      () => {
        drag = null
      },
      { signal },
    )
    canvas.addEventListener(
      'pointerleave',
      () => {
        if (!drag) select(-1)
      },
      { signal },
    )
    canvas.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          preview(Math.max(0, selected))
        }
        if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault()
        spin(false)
        const next = event.key === 'ArrowRight' ? selected + 1 : (selected < 0 ? 0 : selected) - 1
        select((next + photos.length) % photos.length)
        angles[layout] = -photoPosition(layout, selected, photos.length).angle
      },
      { signal },
    )
  }

  function abortBatch() {
    batch.abort()
    for (const task of pending) if (task.signal === batch.signal) pending.delete(task)
  }
  async function load(index: number, current: AbortSignal) {
    let bitmap: ImageBitmap | undefined
    let thumbnail: ImageBitmap | undefined
    try {
      const url = photos[index].url
      const cached = thumbnails.get(url)
      if (cached) {
        thumbnails.delete(url)
        thumbnails.set(url, cached)
        view.thumbnail(index, cached)
        requestDraw()
        return
      }
      try {
        const response = await fetch(url, { signal: current })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const blob = await response.blob()
        if (current.aborted) return
        try {
          bitmap = await createImageBitmap(blob, { resizeWidth: 512, resizeQuality: 'medium' })
        } catch (error) {
          if (!(error instanceof TypeError) || current.aborted) throw error
          bitmap = await createImageBitmap(blob)
        }
      } catch {
        if (current.aborted) return
        failed.add(index)
        actions.failed(failed.size)
      }
      if (current.aborted) return
      if (bitmap) {
        if (!surface) {
          surface = document.createElement('canvas')
          surface.width = surface.height = 256
        }
        const paint = surface.getContext('2d')
        if (!paint) throw new Error('无法创建缩略图画布')
        const side = Math.min(bitmap.width, bitmap.height)
        paint.drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          256,
          256,
        )
        bitmap.close()
        bitmap = undefined
        thumbnail = await createImageBitmap(surface)
      }
      if (!current.aborted) {
        view.thumbnail(index, thumbnail ?? null)
        if (thumbnail) {
          thumbnails.get(url)?.close()
          thumbnails.delete(url)
          thumbnails.set(url, thumbnail)
          thumbnail = undefined
          if (thumbnails.size > 72) {
            const oldest = thumbnails.keys().next().value!
            thumbnails.get(oldest)!.close()
            thumbnails.delete(oldest)
          }
        }
        requestDraw()
      }
    } catch (error) {
      actions.fail(`缩略图处理失败。${errorMessage(error)}`)
    } finally {
      bitmap?.close()
      thumbnail?.close()
    }
  }
  function enqueue(indices: number[]) {
    const current = batch.signal
    for (const index of indices) pending.add({ signal: current, run: () => load(index, current) })
    while (workers < 3 && pending.size) void loadNext()
  }
  function retry() {
    const indices = [...failed]
    failed.clear()
    actions.failed(0)
    enqueue(indices)
  }
  function show(items: Media[]) {
    spin(false)
    cancelGesture()
    abortBatch()
    batch = new AbortController()
    failed.clear()
    actions.failed(0)
    photos = items
    view.reset(items.length)
    select(-1)
    const depth = (index: number) => {
      const point = photoPosition(layout, index, items.length)
      return point.radius * Math.cos(point.angle + angles[layout])
    }
    enqueue(items.map((_, i) => i).sort((a, b) => depth(b) - depth(a)))
  }
  function switchLayout(next: Layout) {
    if (next === layout) return
    spin(false)
    cancelGesture()
    layout = next
    select(-1)
  }
  const view = createRenderer(canvas)
  let resize: ResizeObserver | undefined
  function dispose() {
    if (signal.aborted) return
    listeners.abort()
    abortBatch()
    photos = []
    for (const thumbnail of thumbnails.values()) thumbnail.close()
    thumbnails.clear()
    cancelAnimationFrame(frame)
    canvas.remove()
    try {
      resize?.disconnect()
    } finally {
      view.dispose()
    }
  }
  try {
    host.appendChild(canvas)
    listen()
    view.resize(host.clientWidth, host.clientHeight)
    resize = new ResizeObserver((entries) => {
      if (signal.aborted) return
      const entry = entries.find((item) => item.target === host)
      if (!entry) return
      try {
        view.resize(entry.contentRect.width, entry.contentRect.height)
        requestDraw()
      } catch (error) {
        actions.fail(`照片尺寸更新失败。${errorMessage(error)}`)
      }
    })
    resize.observe(host)
    return { show, switchLayout, spin, dispose, retry }
  } catch (error) {
    try {
      dispose()
    } catch (cleanupError) {
      console.error('清理照片特效失败', cleanupError)
    }
    throw error
  }
}
