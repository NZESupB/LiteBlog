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
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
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
      vi.fn(async () => ({ close })),
    )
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
  it('拖动、取消、多指不打开灯箱，单指轻点停止自动旋转并预览', () => {
    const list = photos(1)
    scene.show(list)
    const pointer = (type: string, x = 30, id = 1) =>
      canvas.dispatchEvent(
        new PointerEvent(type, { pointerId: id, clientX: x, isPrimary: id === 1, bubbles: true }),
      )
    pointer('pointerdown')
    pointer('pointermove', 83)
    pointer('pointerup')
    pointer('pointerdown')
    pointer('pointercancel')
    pointer('pointerup')
    pointer('pointerdown')
    pointer('pointerdown', 50, 2)
    pointer('pointerup')
    expect(actions.preview).not.toHaveBeenCalled()
    scene.spin(true)
    pointer('pointerdown')
    pointer('pointerup')
    expect(actions.spinning).toHaveBeenLastCalledWith(false)
    expect(actions.preview).toHaveBeenCalledExactlyOnceWith(list, 0, canvas)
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
})
