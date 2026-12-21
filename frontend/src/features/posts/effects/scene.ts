import type { Media } from '../../../lib/types'
import { errorMessage } from '../../../lib/types'
import { createRenderer } from './renderer.js'
import { photoPosition, type Layout } from './positions'
export type { Layout }
export type Scene = ReturnType<typeof createScene>

export interface ScreenRect {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}

export interface PreviewContext {
  canvas: HTMLCanvasElement
  getOriginRect: (index: number) => ScreenRect | null
  onOpenStart: (index: number) => void
  onOpenSettled: () => void
  onCloseStart: (index: number) => void
  onCloseFinish: () => void
}

export interface SceneOptions {
  autoSpin?: boolean
}

type SuspendReason = 'drag' | 'lightbox' | 'hidden'

interface RendererView {
  resize: (width: number, height: number) => void
  reset: (count: number) => void
  thumbnail: (index: number, image: ImageBitmap | null) => void
  draw: (layout: Layout, angle: number, selected: number) => boolean | void
  hit: (x: number, y: number) => number
  projectPhotoRect?: (index: number) => ScreenRect | null
  setHiddenPhoto?: (index: number) => void
  dispose: () => void
}

interface Actions {
  preview: (photos: Media[], index: number, context: PreviewContext) => void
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

export function createScene(host: HTMLElement, actions: Actions, options: SceneOptions = {}) {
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
  let autoSpinWanted = Boolean(options.autoSpin)
  const suspendReasons = new Set<SuspendReason>()
  if (document.hidden) suspendReasons.add('hidden')
  let spinRamp = 1
  let drag: { id: number; x: number; y: number; angle: number; moved: boolean; hitIndex: number } | null =
    null
  const failed = new Set<number>()
  const thumbnails = new Map<string, ImageBitmap>()
  let surface: HTMLCanvasElement | undefined
  let pendingTap = -1

  function isActivelySpinning() {
    return autoSpinWanted && suspendReasons.size === 0 && !signal.aborted && photos.length > 0
  }
  function requestDraw() {
    if (!frame && !document.hidden && !suspendReasons.has('lightbox') && !signal.aborted && photos.length) {
      frame = requestAnimationFrame(draw)
    }
  }
  function draw(time: number) {
    frame = 0
    if (isActivelySpinning()) {
      if (last) {
        const dt = Math.min(50, time - last)
        spinRamp = Math.min(1, spinRamp + dt / 250)
        angles[layout] += dt * 0.00018 * spinRamp
      }
      last = time
    }
    try {
      const uploading = view.draw(layout, angles[layout], selected)
      if (isActivelySpinning() || uploading) requestDraw()
    } catch (error) {
      actions.fail(`照片绘制失败。${errorMessage(error)}`)
    }
  }
  function suspend(reason: SuspendReason) {
    if (signal.aborted || suspendReasons.has(reason)) return
    suspendReasons.add(reason)
    last = 0
    if (!isActivelySpinning()) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }
  function resume(reason: SuspendReason) {
    if (signal.aborted || !suspendReasons.delete(reason)) return
    last = 0
    if (reason === 'drag') spinRamp = 0
    if (reason === 'lightbox' || isActivelySpinning()) requestDraw()
  }
  function spin(value: boolean) {
    if (autoSpinWanted === value) return
    autoSpinWanted = value
    last = 0
    spinRamp = 1
    actions.spinning(value)
    if (value) select(-1)
    if (isActivelySpinning()) requestDraw()
    else {
      cancelAnimationFrame(frame)
      frame = 0
    }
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
    select(index)
    actions.preview(photos, index, {
      canvas,
      getOriginRect: (targetIndex) =>
        signal.aborted ? null : (view.projectPhotoRect?.(targetIndex) ?? null),
      onOpenStart: (targetIndex) => {
        if (signal.aborted) return
        view.setHiddenPhoto?.(targetIndex)
        requestDraw()
      },
      onOpenSettled: () => {
        if (signal.aborted) return
        suspend('lightbox')
      },
      onCloseStart: (targetIndex) => {
        if (signal.aborted) return
        view.setHiddenPhoto?.(targetIndex)
        resume('lightbox')
        requestDraw()
      },
      onCloseFinish: () => {
        if (signal.aborted) return
        view.setHiddenPhoto?.(-1)
        if (autoSpinWanted) select(-1)
        resume('lightbox')
        requestDraw()
      },
    })
  }
  function cancelGesture() {
    drag = null
    pendingTap = -1
    resume('drag')
  }
  function listen() {
    document.addEventListener(
      'visibilitychange',
      () => {
        cancelGesture()
        if (document.hidden) suspend('hidden')
        else resume('hidden')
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
          cancelGesture()
          return
        }
        if (event.target !== canvas || event.button !== 0) return
        canvas.setPointerCapture(event.pointerId)
        drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          angle: angles[layout],
          moved: false,
          hitIndex: view.hit(event.clientX, event.clientY),
        }
      },
      { signal, capture: true },
    )
    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (!drag) {
          if (event.pointerType === 'mouse' && !isActivelySpinning()) {
            const index = view.hit(event.clientX, event.clientY)
            if (index !== selected) select(index)
          }
          return
        }
        if (drag.id !== event.pointerId) return
        const dx = event.clientX - drag.x
        if (!drag.moved && Math.hypot(dx, event.clientY - drag.y) < 7) return
        if (!drag.moved && Math.abs(dx) < Math.abs(event.clientY - drag.y)) {
          cancelGesture()
          return
        }
        if (!drag.moved) {
          drag.moved = true
          suspend('drag')
        }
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
        const lockedHit = drag.hitIndex
        drag = null
        resume('drag')
        // 触屏抬手之后浏览器还会合成 click。此时只记录命中，避免该次点击落在刚打开的灯箱背景上。
        if (tap) pendingTap = lockedHit >= 0 ? lockedHit : view.hit(event.clientX, event.clientY)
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
        resume('drag')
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
    cancelGesture()
    abortBatch()
    batch = new AbortController()
    failed.clear()
    actions.failed(0)
    photos = items
    last = 0
    view.setHiddenPhoto?.(-1)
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
    cancelGesture()
    last = 0
    layout = next
    select(-1)
  }
  const view = createRenderer(canvas) as RendererView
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
    actions.spinning(autoSpinWanted)
    return { show, switchLayout, spin, suspend, resume, dispose, retry }
  } catch (error) {
    try {
      dispose()
    } catch (cleanupError) {
      console.error('清理照片特效失败', cleanupError)
    }
    throw error
  }
}
