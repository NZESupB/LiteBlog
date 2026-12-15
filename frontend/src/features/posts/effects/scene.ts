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

export function createScene(host: HTMLElement, actions: Actions) {
  const canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'group')
  const view = createRenderer(canvas)
  host.appendChild(canvas)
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
      view.draw(layout, angles[layout], selected)
      if (rotating) requestDraw()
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
  const resize = new ResizeObserver(requestDraw)
  resize.observe(host)
  document.addEventListener(
    'visibilitychange',
    () => {
      drag = null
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
      if (!event.isPrimary || drag) {
        drag = null
        return
      }
      if (event.target !== canvas || event.button !== 0) return
      canvas.setPointerCapture(event.pointerId)
      spin(false)
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, angle: angles[layout], moved: false }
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
      if (tap) preview(view.hit(event.clientX, event.clientY))
    },
    { signal },
  )
  for (const type of ['lostpointercapture', 'pointercancel'])
    canvas.addEventListener(
      type,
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

  // 只保留本组缩略图。解码本身不能中止，换组后仍会关闭迟到的位图。
  const queue: number[] = []
  let workers = 0
  async function load() {
    workers++
    try {
      while (queue.length && !signal.aborted) {
        const index = queue.shift()!
        const current = batch.signal
        let bitmap: ImageBitmap | undefined
        try {
          const response = await fetch(photos[index].url, { signal: current })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const blob = await response.blob()
          if (current.aborted) continue
          bitmap = await createImageBitmap(blob)
          if (!current.aborted) view.thumbnail(index, bitmap)
        } catch {
          if (current.aborted) continue
          failed.add(index)
          actions.failed(failed.size)
          view.thumbnail(index, null)
        } finally {
          bitmap?.close()
        }
        if (!current.aborted) requestDraw()
      }
    } catch (error) {
      actions.fail(`缩略图处理失败。${errorMessage(error)}`)
    } finally {
      workers--
    }
  }
  function enqueue(indices: number[]) {
    queue.push(...indices)
    while (workers < 3 && queue.length) void load()
  }
  function retry() {
    const indices = [...failed]
    failed.clear()
    actions.failed(0)
    enqueue(indices)
  }
  function show(items: Media[]) {
    spin(false)
    drag = null
    batch.abort()
    batch = new AbortController()
    queue.length = 0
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
    drag = null
    layout = next
    select(-1)
  }
  function dispose() {
    listeners.abort()
    batch.abort()
    queue.length = 0
    photos = []
    resize.disconnect()
    cancelAnimationFrame(frame)
    view.dispose()
    canvas.remove()
  }
  return { show, switchLayout, spin, dispose, retry }
}
