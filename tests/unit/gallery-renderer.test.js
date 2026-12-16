import { beforeEach, expect, it, vi } from 'vitest'
import { BufferGeometry, Material, Texture, WebGLRenderer } from 'three'
import { createRenderer } from '../../frontend/src/features/posts/effects/renderer.js'

// 只替换 WebGL 驱动，纹理、几何体、材质和布局仍由实际 Three.js 创建。
const driver = vi.hoisted(() => ({
  setPixelRatio: vi.fn(),
  setSize: vi.fn(),
  render: vi.fn(),
  dispose: vi.fn(),
}))
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal()),
  WebGLRenderer: vi.fn(
    class {
      constructor() {
        return driver
      }
    },
  ),
}))

const loseContext = vi.fn()
const context = { isContextLost: () => false, getExtension: () => ({ loseContext }) }
const paint = {
  createRadialGradient: () => ({ addColorStop() {} }),
  fillRect() {},
  translate() {},
  lineTo() {},
  fill() {},
  drawImage() {},
}
let canvas, geometry, texture, material
beforeEach(() => {
  canvas = document.createElement('canvas')
  Object.defineProperties(canvas, { clientWidth: { value: 390 }, clientHeight: { value: 844 } })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((type) =>
    type === 'webgl2' ? context : paint,
  )
  geometry = vi.spyOn(BufferGeometry.prototype, 'dispose')
  texture = vi.spyOn(Texture.prototype, 'dispose')
  material = vi.spyOn(Material.prototype, 'dispose')
})

it('Three.js 构造异常时释放先前取得的上下文并保留原异常', () => {
  const error = new Error('模拟 WebGL 初始化中断')
  WebGLRenderer.mockImplementationOnce(
    class {
      constructor() {
        throw error
      }
    },
  )
  expect(() => createRenderer(canvas)).toThrow(error)
  expect(loseContext).toHaveBeenCalledOnce()
  expect(driver.dispose).not.toHaveBeenCalled()
})

it('连续三次初始化第二张纹理失败后，每次都清理，第四次成功并可正常换组、退出', () => {
  const error = new Error('模拟星芒纹理创建失败')
  const paintStar = vi.spyOn(paint, 'translate')
  for (let i = 1; i <= 3; i++) {
    paintStar.mockImplementationOnce(() => {
      throw error
    })
    expect(() => createRenderer(canvas)).toThrow(error)
    for (const call of [geometry, texture, material, driver.dispose, loseContext])
      expect(call).toHaveBeenCalledTimes(i)
  }
  const view = createRenderer(canvas)
  view.reset(1)
  view.thumbnail(0, { width: 10, height: 10 })
  view.draw('tree', 0, -1)
  view.draw('galaxy', 0, -1)
  view.reset(1)
  expect(texture).toHaveBeenCalledTimes(4)
  view.dispose()
  view.dispose()
  expect(driver.dispose).toHaveBeenCalledTimes(4)
  expect(loseContext).toHaveBeenCalledTimes(4)
  expect(geometry).toHaveBeenCalledTimes(11)
  expect(material).toHaveBeenCalledTimes(14)
  expect(texture).toHaveBeenCalledTimes(6)
  for (const call of [geometry, material, texture])
    expect(new Set(call.mock.contexts).size).toBe(call.mock.calls.length)
})

it('首次绘制中途抛错，尚未挂到场景的装饰几何体也会回收', () => {
  const view = createRenderer(canvas)
  const error = new Error('模拟星尘渲染中断')
  vi.spyOn(BufferGeometry.prototype, 'setAttribute').mockImplementationOnce(() => {
    throw error
  })
  expect(() => view.draw('tree', 0, -1)).toThrow(error)
  view.dispose()
  expect(geometry).toHaveBeenCalledTimes(3)
  expect(loseContext).toHaveBeenCalledOnce()
})

it('释放某项资源失败仍继续清理，并保留原始故障和清理异常', () => {
  const error = new Error('模拟星芒纹理创建失败')
  const cleanupError = new Error('模拟纹理释放失败')
  vi.spyOn(paint, 'translate').mockImplementationOnce(() => {
    throw error
  })
  texture.mockImplementationOnce(() => {
    throw cleanupError
  })
  expect(() => createRenderer(canvas)).toThrow(
    expect.objectContaining({
      cause: error,
      errors: [error, expect.objectContaining({ errors: [cleanupError] })],
    }),
  )
  for (const call of [geometry, material, driver.dispose, loseContext]) expect(call).toHaveBeenCalledOnce()
})
