import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureGallery } from '../../frontend/src/features/posts/effects/gallery'
import { photoPosition } from '../../frontend/src/features/posts/effects/positions'
import { createScene } from '../../frontend/src/features/posts/effects/scene'
import type { Media } from '../../frontend/src/lib/types'

const view = vi.hoisted(() => ({
  reset: vi.fn(),
  thumbnail: vi.fn(),
  draw: vi.fn(),
  hit: vi.fn(() => 0),
  resize: vi.fn(),
  projectPhotoRect: vi.fn(() => ({ left: 160, top: 220, width: 80, height: 80, right: 240, bottom: 300 })),
  setHiddenPhoto: vi.fn(),
  dispose: vi.fn(),
}))
vi.mock('../../frontend/src/features/posts/effects/renderer.js', () => ({ createRenderer: () => view }))

const photos = (count: number): Media[] =>
  Array.from({ length: count }, (_, id) => ({
    id,
    type: 'image',
    url: `/uploads/${id}.png`,
  }))
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('特效相册范围', () => {
  it.each([1, 5, 36, 37, 100])('%i 张照片按可见位置分页，保留实况静帧和原始顺序', (count) => {
    const items = photos(count)
    items[0].live = true
    const mixed: Media[] = [{ id: -1, type: 'video', url: '/uploads/a.mp4' }, ...items]
    document.body.innerHTML = `<div class="page-motion"><button></button>${'<div class="gallery-photo"></div>'.repeat(mixed.length)}</div>`
    const tiles = document.querySelectorAll('.gallery-photo')
    const anchor = tiles[tiles.length - 1]
    const rect = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 100))
    const session = captureGallery(mixed, document.querySelector('button')!)
    expect(session.photos).toEqual(items)
    expect(session.start).toBe(Math.floor((count - 1) / 36) * 36)
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    rect.mockReturnValue(new DOMRect(0, 360, 100, 100))
    session.restore()
    expect(scroll).toHaveBeenCalledWith({ top: 260, behavior: 'instant' })
  })
  it.each(['tree', 'galaxy'] as const)('%s 的稀疏和完整布局均为有限且不重复的位置', (layout) => {
    for (const count of [1, 2, 5, 6, 36]) {
      const positions = photos(count).map(({ id }) => photoPosition(layout, id, count))
      expect(positions.every((point) => Object.values(point).every(Number.isFinite))).toBe(true)
      expect(new Set(positions.map((point) => point.radius)).size).toBe(count)
    }
  })
})

describe('特效生命周期', () => {
  const actions = { preview: vi.fn(), spinning: vi.fn(), failed: vi.fn(), fail: vi.fn() }
  const disconnect = vi.fn()
  const close = vi.fn()
  let scene: ReturnType<typeof createScene>
  let canvas: HTMLCanvasElement
  let draw: FrameRequestCallback
  let resized: ResizeObserverCallback
  beforeEach(() => {
    vi.clearAllMocks()
    view.hit.mockReturnValue(0)
    view.projectPhotoRect.mockReturnValue({ left: 160, top: 220, width: 80, height: 80, right: 240, bottom: 300 })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resized = callback
        }
        observe() {}
        disconnect = disconnect
      },
    )
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb) => {
        draw = cb
        return 42
      }),
    )
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, blob: async () => new Blob() })),
    )
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (source) => ({ close, width: 256, height: source instanceof Blob ? 192 : 256 })),
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    scene = createScene(document.body, actions)
    canvas = document.querySelector('canvas')!
    canvas.setPointerCapture = vi.fn()
    Object.defineProperty(canvas, 'clientWidth', { value: 400 })
  })
  afterEach(() => {
    if (canvas.isConnected) scene.dispose()
  })
  it('先加载三张，布局切换复用缩略图并保留各自角度，静止时不持续刷新', async () => {
    scene.show(photos(5))
    expect(fetch).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(5))
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    draw(1)
    const angle = view.draw.mock.lastCall![1]
    expect(angle).not.toBe(0)
    scene.switchLayout('galaxy')
    draw(2)
    expect(view.draw).toHaveBeenLastCalledWith('galaxy', 0, -1)
    scene.switchLayout('tree')
    draw(3)
    expect(view.draw).toHaveBeenLastCalledWith('tree', angle, -1)
    expect(requestAnimationFrame).toHaveBeenCalledTimes(3)
    expect(fetch).toHaveBeenCalledTimes(5)
    expect(view.reset).toHaveBeenCalledTimes(1)
  })
  it('拖动、取消、多指不打开灯箱，旋转中单指轻点锁定按下目标、保持自动旋转并打开预览', () => {
    const list = photos(2)
    scene.show(list)
    const pointer = (type: string, x = 30, id = 1) =>
      canvas.dispatchEvent(
        new PointerEvent(type, { pointerId: id, clientX: x, isPrimary: id === 1, bubbles: true }),
      )
    const finish = () => {
      pointer('pointerup')
      pointer('lostpointercapture')
      pointer('click')
    }
    pointer('pointerdown')
    pointer('pointermove', 83)
    finish()
    pointer('pointerdown')
    pointer('pointercancel')
    finish()
    pointer('pointerdown')
    pointer('pointerdown', 50, 2)
    finish()
    view.hit.mockReturnValueOnce(-1).mockReturnValueOnce(-1)
    pointer('pointerdown')
    finish()
    for (const change of [() => scene.show(list), () => scene.switchLayout('galaxy')]) {
      pointer('pointerdown')
      pointer('pointerup')
      change()
      pointer('click')
    }
    expect(actions.preview).not.toHaveBeenCalled()
    scene.spin(true)
    // pointerdown 命中第 1 张，pointerup 时即使已经转偏（hit 返回 -1）也以按下瞬间锁定目标为准。
    view.hit.mockReturnValueOnce(1).mockReturnValueOnce(-1)
    pointer('pointerdown')
    finish()
    pointer('click')
    expect(actions.spinning).toHaveBeenLastCalledWith(true)
    expect(actions.preview).toHaveBeenCalledOnce()
    const [previewList, previewIndex, context] = actions.preview.mock.calls[0]
    expect(previewList).toEqual(list)
    expect(previewIndex).toBe(1)
    expect(context.canvas).toBe(canvas)
  })
  it('默认开启自动旋转，切布局/换组/拖拽松手后继续旋转，方向键聚焦时停止', () => {
    scene.dispose()
    actions.spinning.mockClear()
    const autoScene = createScene(document.body, actions, { autoSpin: true })
    const autoCanvas = document.querySelector('canvas')!
    autoCanvas.setPointerCapture = vi.fn()
    Object.defineProperty(autoCanvas, 'clientWidth', { value: 400 })
    expect(actions.spinning).toHaveBeenLastCalledWith(true)

    autoScene.show(photos(5))
    draw(100)
    draw(132)
    const angleAfterSpin = view.draw.mock.lastCall![1]
    expect(angleAfterSpin).toBeGreaterThan(0)

    // 切布局与翻页保持自动旋转意图
    autoScene.switchLayout('galaxy')
    draw(164)
    draw(196)
    expect(view.draw.mock.lastCall![0]).toBe('galaxy')
    expect(view.draw.mock.lastCall![1]).toBeGreaterThan(0)
    autoScene.show(photos(3))
    expect(actions.spinning).toHaveBeenLastCalledWith(true)

    // 拖动过程临时挂起，松手后恢复旋转且不闪烁按钮状态
    const beforeDragCalls = actions.spinning.mock.calls.length
    autoCanvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 50, isPrimary: true, bubbles: true }))
    autoCanvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 110, isPrimary: true, bubbles: true }))
    const draggedAngle = view.draw.mock.lastCall![1]
    draw(230)
    expect(view.draw.mock.lastCall![1]).not.toBe(draggedAngle)
    autoCanvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 110, isPrimary: true, bubbles: true }))
    const afterRelease = view.draw.mock.lastCall![1]
    draw(260)
    draw(300)
    expect(view.draw.mock.lastCall![1]).toBeGreaterThan(afterRelease)
    expect(actions.spinning.mock.calls.length).toBe(beforeDragCalls)

    // 键盘左右方向键显式停止自动旋转
    autoCanvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(actions.spinning).toHaveBeenLastCalledWith(false)
    autoScene.dispose()
  })
  it('特效灯箱双通道非线性扩大/缩小并在稳态挂起底层渲染、关闭瞬间唤醒续转', async () => {
    vi.resetModules()
    const shell = new DOMParser().parseFromString(readFileSync('frontend/index.html', 'utf8'), 'text/html')
    const box = shell.querySelector<HTMLDialogElement>('#lightbox')!
    box.showModal = () => {
      box.open = true
    }
    box.close = () => {
      box.open = false
    }
    document.body.append(box)
    const viewport = box.querySelector<HTMLElement>('#lightboxViewport')!
    Object.defineProperty(viewport, 'clientWidth', { value: 1200, configurable: true })
    Object.defineProperty(viewport, 'clientHeight', { value: 900, configurable: true })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.stubGlobal('scrollTo', vi.fn())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    const motionCalls: Array<{ node: unknown; values: unknown; options: Record<string, unknown> }> = []
    vi.stubGlobal('Motion', {
      MotionValue: class {
        value: number
        constructor(value: number) {
          this.value = value
        }
      },
      animate(node: unknown, values: unknown, options: Record<string, unknown>) {
        motionCalls.push({ node, values, options })
        if (typeof options.onUpdate === 'function') {
          const update = options.onUpdate as (value: number) => void
          update(0)
          update(1)
        }
        return {
          stop() {},
          then(resolve: () => void) {
            return Promise.resolve().then(resolve)
          },
        }
      },
    })
    const images: HTMLImageElement[] = []
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          const img = document.createElement('img')
          img.decode = async () => {}
          vi.spyOn(img, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 60, 800, 600))
          images.push(img)
          return img
        }
      },
    )
    const { openLightbox, closeLightbox } = await import('../../frontend/src/native/lightbox.js')
    const { motionEasing, motionTiming } = await import('../../frontend/src/native/ui/motion.js')

    scene.dispose()
    const autoScene = createScene(document.body, actions, { autoSpin: true })
    const autoCanvas = document.querySelector('canvas')!
    autoCanvas.setPointerCapture = vi.fn()
    actions.preview.mockImplementation((items, index, context) =>
      openLightbox(items, index, context.canvas, {
        motionPreset: 'effects',
        getOriginRect: context.getOriginRect,
        onOpenStart: context.onOpenStart,
        onOpenSettled: context.onOpenSettled,
        onCloseStart: context.onCloseStart,
        onCloseFinish: context.onCloseFinish,
      }),
    )

    const list = photos(6)
    autoScene.show(list)
    view.hit.mockReturnValueOnce(2)
    autoCanvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 200, isPrimary: true, bubbles: true }))
    autoCanvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 200, isPrimary: true, bubbles: true }))
    autoCanvas.dispatchEvent(new MouseEvent('click', { bubbles: true }))

    images[0].dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(view.setHiddenPhoto).toHaveBeenCalledWith(2))
    await vi.waitFor(() =>
      expect(motionCalls.some((call) => call.options.ease === motionEasing.expand && call.options.duration === motionTiming.effectsOpen / 1000)).toBe(true),
    )
    expect(
      motionCalls.some((call) => call.options.ease === motionEasing.fadeInFast && call.options.duration === motionTiming.effectsOpenFade / 1000),
    ).toBe(true)
    // 展开稳态挂起底层 WebGL 帧循环
    await vi.waitFor(() => expect(cancelAnimationFrame).toHaveBeenCalled())
    const rafCountWhileSettled = vi.mocked(requestAnimationFrame).mock.calls.length

    motionCalls.length = 0
    // 关闭动画逐帧读取旋转中的最新 3D 投影坐标，最终落点跟随槽位而非关闭起点
    view.projectPhotoRect
      .mockReturnValueOnce({ left: 160, top: 220, width: 80, height: 80, right: 240, bottom: 300 })
      .mockReturnValue({ left: 260, top: 320, width: 80, height: 80, right: 340, bottom: 400 })
    await closeLightbox()
    // 关闭瞬间立即唤醒底层渲染，并使用非线性缩小曲线
    expect(vi.mocked(requestAnimationFrame).mock.calls.length).toBeGreaterThan(rafCountWhileSettled)
    expect(
      motionCalls.some((call) => call.options.ease === motionEasing.collapse && call.options.duration === motionTiming.effectsClose / 1000),
    ).toBe(true)
    expect(
      motionCalls.some((call) => call.options.ease === motionEasing.fadeOutLate && call.options.duration === motionTiming.effectsClose / 1000),
    ).toBe(true)
    expect(images[0].style.transform).toContain('translate(-200px, 0px)')
    expect(view.setHiddenPhoto).toHaveBeenLastCalledWith(-1)
    expect(actions.spinning).toHaveBeenLastCalledWith(true)
    actions.preview.mockReset()
    autoScene.dispose()
  })
  it('触屏的合成点击只打开一次真实灯箱，慢图加载后仍可见，下一次点背景关闭', async () => {
    vi.resetModules()
    const shell = new DOMParser().parseFromString(readFileSync('frontend/index.html', 'utf8'), 'text/html')
    const box = shell.querySelector<HTMLDialogElement>('#lightbox')!
    // jsdom 没有原生 top layer，模拟浏览器的两个 dialog 方法。
    box.showModal = () => {
      box.open = true
    }
    box.close = () => {
      box.open = false
    }
    document.body.append(box)
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('scrollTo', vi.fn())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    const images: HTMLImageElement[] = []
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          const img = document.createElement('img')
          img.decode = async () => {}
          images.push(img)
          return img
        }
      },
    )
    const { openLightbox } = await import('../../frontend/src/native/lightbox.js')
    actions.preview.mockImplementation((items, index, context) =>
      openLightbox(items, index, context.canvas, {
        motionPreset: 'effects',
        getOriginRect: context.getOriginRect,
        onOpenStart: context.onOpenStart,
        onOpenSettled: context.onOpenSettled,
        onCloseStart: context.onCloseStart,
        onCloseFinish: context.onCloseFinish,
      }),
    )
    const stage = box.querySelector('#lightboxStage')!
    const event = (node: Element, type: string) =>
      node.dispatchEvent(
        new PointerEvent(type, {
          pointerType: 'touch',
          pointerId: 1,
          isPrimary: true,
          bubbles: true,
          clientX: 232,
          clientY: 410,
        }),
      )
    const list = photos(36)
    scene.show(list)
    for (const [layout, index] of [
      ['tree', 11],
      ['galaxy', 30],
    ] as const) {
      scene.switchLayout(layout)
      view.hit.mockReturnValueOnce(index)
      images.length = 0
      actions.preview.mockClear()
      event(canvas, 'pointerdown')
      event(canvas, 'pointerup')
      event(canvas, 'lostpointercapture')
      event(canvas, 'pointerleave')
      // 慢图尚未显示，若提前打开，浏览器会把同一次点击交给上层背景。
      event(box.open ? stage : canvas, 'click')
      expect(box.open).toBe(true)
      expect(box.querySelector('#lightboxImg')?.hasAttribute('hidden')).toBe(true)
      images[0].dispatchEvent(new Event('load'))
      await vi.waitFor(() =>
        expect(box.querySelector('#lightboxImg')?.getAttribute('src')).toBe(list[index].url),
      )
      expect(box.open).toBe(true)
      expect(box.querySelector('#lightboxImg')?.hasAttribute('hidden')).toBe(false)
      expect(actions.preview).toHaveBeenCalledOnce()
      for (const type of ['pointerdown', 'pointerup', 'click']) event(stage, type)
      expect(box.open).toBe(false)
      expect(document.activeElement).toBe(canvas)
    }
    actions.preview.mockReset()
  })
  it('失败占位只重试缺图', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('断网'))
    scene.show(photos(2))
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(2))
    expect(actions.failed).toHaveBeenLastCalledWith(1)
    scene.retry()
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2))
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(actions.failed).toHaveBeenLastCalledWith(0)
  })
  it('以降采样参数解码并缓存方形缩略图，换组返回时不再请求或解码', async () => {
    const original = { width: 512, height: 384, close: vi.fn() }
    const thumbnail = { width: 256, height: 256, close: vi.fn() }
    vi.mocked(createImageBitmap).mockResolvedValueOnce(original).mockResolvedValueOnce(thumbnail)
    const first = photos(1)
    scene.show(first)
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledWith(0, thumbnail))
    expect(createImageBitmap).toHaveBeenNthCalledWith(1, expect.any(Blob), {
      resizeWidth: 512,
      resizeQuality: 'medium',
    })
    const surface = vi.mocked(createImageBitmap).mock.calls[1][0] as HTMLCanvasElement
    expect(surface.width).toBe(256)
    expect(surface.height).toBe(256)
    expect(surface.getContext('2d')!.drawImage).toHaveBeenCalledWith(
      original,
      64,
      0,
      384,
      384,
      0,
      0,
      256,
      256,
    )
    expect(original.close).toHaveBeenCalledOnce()
    expect(thumbnail.close).not.toHaveBeenCalled()
    scene.show([{ ...first[0], url: '/uploads/other.png' }])
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(2))
    scene.show(first)
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(3))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(createImageBitmap).toHaveBeenCalledTimes(4)
    expect(view.thumbnail).toHaveBeenLastCalledWith(0, thumbnail)
    scene.dispose()
    expect(thumbnail.close).toHaveBeenCalledOnce()
  })
  it('缓存保留最近72张并关闭淘汰项，退出释放其余缩略图', async () => {
    const snapshots: Array<{ close: ReturnType<typeof vi.fn>; width: number; height: number }> = []
    vi.mocked(createImageBitmap).mockImplementation(async (source) => {
      const bitmap = { close: vi.fn(), width: 256, height: 256 }
      if (!(source instanceof Blob)) snapshots.push(bitmap)
      return bitmap
    })
    const batches = Array.from({ length: 3 }, (_, batch) =>
      photos(36).map((item) => ({ ...item, url: `/uploads/${batch}-${item.id}.png` })),
    )
    for (let batch = 0; batch < 2; batch++) {
      scene.show(batches[batch])
      await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes((batch + 1) * 36))
    }
    expect(snapshots).toHaveLength(72)
    expect(snapshots.every((bitmap) => bitmap.close.mock.calls.length === 0)).toBe(true)
    scene.show(batches[0])
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(108))
    expect(fetch).toHaveBeenCalledTimes(72)
    scene.show(batches[2])
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(144))
    expect(snapshots.slice(36, 72).every((bitmap) => bitmap.close.mock.calls.length === 1)).toBe(true)
    expect(snapshots.slice(0, 36).every((bitmap) => bitmap.close.mock.calls.length === 0)).toBe(true)
    scene.dispose()
    expect(snapshots.every((bitmap) => bitmap.close.mock.calls.length === 1)).toBe(true)
  })
  it('仅解码选项不受支持时回退，真实解码错误显示失败占位', async () => {
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new TypeError('不支持resizeWidth'))
    scene.show(photos(1))
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledOnce())
    expect(createImageBitmap).toHaveBeenNthCalledWith(2, expect.any(Blob))
    vi.mocked(createImageBitmap).mockClear().mockRejectedValueOnce(new Error('图片已损坏'))
    scene.show([{ ...photos(1)[0], url: '/uploads/broken.png' }])
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(2))
    expect(createImageBitmap).toHaveBeenCalledOnce()
    expect(view.thumbnail).toHaveBeenLastCalledWith(0, null)
    expect(actions.failed).toHaveBeenLastCalledWith(1)
  })
  it('裁切位图迟到后换组或退出会关闭，绝不缓存或交给渲染器', async () => {
    const original = { width: 512, height: 384, close: vi.fn() }
    const late = Promise.withResolvers<ImageBitmap>()
    const thumbnail = { width: 256, height: 256, close: vi.fn() }
    vi.mocked(createImageBitmap).mockResolvedValueOnce(original).mockReturnValueOnce(late.promise)
    scene.show(photos(1))
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(2))
    scene.dispose()
    late.resolve(thumbnail)
    await vi.waitFor(() => expect(thumbnail.close).toHaveBeenCalledOnce())
    expect(original.close).toHaveBeenCalledOnce()
    expect(view.thumbnail).not.toHaveBeenCalled()
  })
  it('初始化读取一次尺寸，观察器传递内容尺寸并请求绘制', () => {
    expect(view.resize).toHaveBeenCalledWith(0, 0)
    scene.show(photos(1))
    draw(1)
    const width = vi.spyOn(document.body, 'clientWidth', 'get')
    const height = vi.spyOn(document.body, 'clientHeight', 'get')
    resized(
      [{ target: document.body, contentRect: new DOMRect(0, 0, 720, 460) } as ResizeObserverEntry],
      {} as ResizeObserver,
    )
    expect(view.resize).toHaveBeenLastCalledWith(720, 460)
    expect(width).not.toHaveBeenCalled()
    expect(height).not.toHaveBeenCalled()
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)
  })
  it('换组与退出时取消请求，关闭迟到位图并释放监听、帧、画布和渲染器', async () => {
    const late = Promise.withResolvers<ImageBitmap>()
    vi.mocked(createImageBitmap).mockReturnValueOnce(late.promise)
    scene.show(photos(1))
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledOnce())
    scene.show(photos(36))
    scene.spin(true)
    scene.dispose()
    late.resolve({ close, width: 1, height: 1 })
    await vi.waitFor(() => expect(close).toHaveBeenCalled())
    for (const [, options] of vi.mocked(fetch).mock.calls) expect(options?.signal?.aborted).toBe(true)
    canvas.dispatchEvent(new Event('webglcontextlost'))
    expect(actions.fail).not.toHaveBeenCalled()
    expect(view.thumbnail).not.toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(cancelAnimationFrame).toHaveBeenCalledWith(42)
    expect(view.dispose).toHaveBeenCalledOnce()
    expect(canvas.isConnected).toBe(false)
  })
  it('观察器初始化连续三次失败都清理已绑定的资源，之后可正常进入退出', () => {
    scene.dispose()
    const error = new Error('模拟观察器初始化失败')
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
    for (let i = 1; i <= 3; i++) {
      let orphan: HTMLCanvasElement
      observe.mockImplementationOnce(() => {
        orphan = document.querySelector('canvas')!
        throw error
      })
      expect(() => createScene(document.body, actions)).toThrow(error)
      expect(document.querySelectorAll('canvas')).toHaveLength(0)
      expect(view.dispose).toHaveBeenCalledTimes(i + 1)
      expect(disconnect).toHaveBeenCalledTimes(i + 1)
      orphan!.dispatchEvent(new Event('webglcontextlost'))
      expect(actions.fail).not.toHaveBeenCalled()
    }
    const next = createScene(document.body, actions)
    next.show(photos(1))
    next.dispose()
    expect(view.dispose).toHaveBeenCalledTimes(5)
    expect(document.querySelector('canvas')).toBeNull()
  })
  it('旧场景有三张图解码未完成，快速重进共享并发上限并跳过已卸载的场景', async () => {
    const slow = Promise.withResolvers<ImageBitmap>()
    for (let i = 0; i < 3; i++) vi.mocked(createImageBitmap).mockReturnValueOnce(slow.promise)
    scene.show(photos(36))
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(3))
    scene.dispose()
    const skipped = createScene(document.body, actions)
    skipped.show(photos(36))
    skipped.dispose()
    const next = createScene(document.body, actions)
    next.show(photos(5))
    expect(fetch).toHaveBeenCalledTimes(3)
    slow.resolve({ close, width: 4096, height: 3072 })
    await vi.waitFor(() => expect(view.thumbnail).toHaveBeenCalledTimes(5))
    expect(fetch).toHaveBeenCalledTimes(8)
    expect(close).toHaveBeenCalledTimes(8)
    expect(view.thumbnail.mock.calls.every(([, bitmap]) => bitmap.width !== 4096)).toBe(true)
    next.dispose()
  })
})
