import { beforeEach, expect, it, vi } from 'vitest'
import { BufferGeometry, Material, Matrix4, PerspectiveCamera, Texture, Vector3, WebGLRenderer } from 'three'
import { createRenderer } from '../../frontend/src/features/posts/effects/renderer.js'

// 只替换 WebGL 驱动，纹理、几何体、材质和布局仍由实际 Three.js 创建。
const driver = vi.hoisted(() => ({
  setPixelRatio: vi.fn(),
  setSize: vi.fn(),
  render: vi.fn(),
  initTexture: vi.fn(),
  copyTextureToTexture: vi.fn(),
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
  fillText() {},
}
let canvas, geometry, texture, material
beforeEach(() => {
  canvas = document.createElement('canvas')
  Object.defineProperties(canvas, { clientWidth: { value: 390 }, clientHeight: { value: 844 } })
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 30, 390, 844))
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

it('连续三次初始化星芒失败后都清理，第四次成功可正常换组和幂等退出', () => {
  const error = new Error('模拟星芒纹理创建失败')
  const paintStar = vi.spyOn(paint, 'translate')
  for (let i = 1; i <= 3; i++) {
    paintStar.mockImplementationOnce(() => {
      throw error
    })
    expect(() => createRenderer(canvas)).toThrow(error)
    for (const call of [geometry, material, driver.dispose, loseContext])
      expect(call).toHaveBeenCalledTimes(i)
    expect(texture).not.toHaveBeenCalled()
  }
  const view = createRenderer(canvas)
  view.resize(390, 844)
  view.reset(1)
  view.thumbnail(0, { width: 10, height: 10 })
  view.draw('tree', 0, -1)
  view.draw('galaxy', 0, -1)
  view.reset(1)
  expect(texture).not.toHaveBeenCalled()
  view.dispose()
  view.dispose()
  expect(driver.dispose).toHaveBeenCalledTimes(4)
  expect(loseContext).toHaveBeenCalledTimes(4)
  expect(geometry).toHaveBeenCalledTimes(8)
  expect(material).toHaveBeenCalledTimes(10)
  expect(texture).toHaveBeenCalledTimes(2)
  for (const call of [geometry, material, texture])
    expect(new Set(call.mock.contexts).size).toBe(call.mock.calls.length)
})

it('首次绘制中途抛错，尚未挂到场景的装饰几何体也会回收', () => {
  const view = createRenderer(canvas)
  view.resize(390, 844)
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
  material.mockImplementationOnce(() => {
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

it('关闭透明合成和MSAA，按屏幕档位限制像素预算', () => {
  const view = createRenderer(canvas)
  expect(canvas.getContext).toHaveBeenCalledWith(
    'webgl2',
    expect.objectContaining({ alpha: false, antialias: false, powerPreference: 'high-performance' }),
  )
  view.resize(390, 844)
  expect(driver.setPixelRatio).toHaveBeenLastCalledWith(Math.min(devicePixelRatio, 1.5))
  view.resize(3840, 2160)
  expect(driver.setPixelRatio.mock.lastCall[0] ** 2 * 3840 * 2160).toBeLessThanOrEqual(1800001)
  view.resize(0, 0)
  view.draw('tree', 0, -1)
  expect(driver.render).not.toHaveBeenCalled()
  view.dispose()
})

it('稳态绘制不读DOM也不重算投影，布局和尺寸变化才更新', () => {
  const view = createRenderer(canvas)
  view.resize(390, 844)
  view.reset(36)
  const projection = vi.spyOn(PerspectiveCamera.prototype, 'updateProjectionMatrix')
  const bounds = vi.spyOn(canvas, 'getBoundingClientRect')
  view.draw('tree', 0, -1)
  for (let frame = 1; frame < 50; frame++) view.draw('tree', frame * 0.01, -1)
  expect(projection).toHaveBeenCalledOnce()
  expect(bounds).toHaveBeenCalledTimes(1)
  view.draw('galaxy', 0, -1)
  expect(projection).toHaveBeenCalledTimes(2)
  view.resize(390, 844)
  view.draw('galaxy', 0, -1)
  expect(projection).toHaveBeenCalledTimes(2)
  view.resize(400, 844)
  view.draw('galaxy', 0, -1)
  expect(projection).toHaveBeenCalledTimes(3)
  view.dispose()
})

it('36张照片合成单个实例网格、图集按帧最多上传两格，静止也能排空', () => {
  const view = createRenderer(canvas)
  view.resize(390, 844)
  view.reset(36)
  for (let frame = 0; frame < 18; frame++) view.draw('tree', 0, -1)
  expect(view.draw('tree', 0, -1)).toBe(false)
  driver.copyTextureToTexture.mockClear()
  const uploads = []
  driver.copyTextureToTexture.mockImplementationOnce((source, target, region, destination) =>
    uploads.push({
      sourceY: region.min.y,
      sourceHeight: region.max.y - region.min.y,
      destinationX: destination.x,
      destinationY: destination.y,
    }),
  )
  driver.copyTextureToTexture.mockImplementationOnce((source, target, region, destination) =>
    uploads.push({
      sourceY: region.min.y,
      sourceHeight: region.max.y - region.min.y,
      destinationX: destination.x,
      destinationY: destination.y,
    }),
  )
  for (let index = 0; index < 5; index++) view.thumbnail(index, { width: 512, height: 384 })
  expect(view.draw('tree', 0, -1)).toBe(true)
  expect(driver.copyTextureToTexture).toHaveBeenCalledTimes(2)
  // 图集纹理 flipY 后需从翻转行读取顶部照片格，否则会复制到底部空白区域。
  expect(uploads).toEqual([
    { sourceY: 1280, sourceHeight: 256, destinationX: 0, destinationY: 1280 },
    { sourceY: 1280, sourceHeight: 256, destinationX: 256, destinationY: 1280 },
  ])
  expect(view.draw('tree', 0, -1)).toBe(true)
  expect(view.draw('tree', 0, -1)).toBe(false)
  expect(driver.copyTextureToTexture).toHaveBeenCalledTimes(5)
  const scene = driver.render.mock.lastCall[0]
  const photos = scene.children.find((child) => child.isInstancedMesh)
  expect(photos.count).toBe(36)
  expect(photos.material.map.generateMipmaps).toBe(false)
  expect(photos.material.map.image.width).toBe(1536)
  const points = []
  scene.traverse((child) => {
    if (child.isPoints) points.push(child)
  })
  expect(points).toHaveLength(2)
  expect(points.reduce((sum, point) => sum + point.geometry.attributes.position.count, 0)).toBeLessThan(2700)
  expect(points.every((point) => !point.material.depthWrite)).toBe(true)
  expect(() => view.reset(37)).toThrow(RangeError)
  view.dispose()
})

it('投影矩形能命中对应实例，隐藏槽位不参与点选且能恢复', () => {
  const view = createRenderer(canvas)
  view.resize(390, 844)
  view.reset(1)
  expect(view.projectPhotoRect(0)).toBeNull()
  view.draw('tree', 0, 0)
  const rect = view.projectPhotoRect(0)
  expect(rect.width).toBeGreaterThanOrEqual(40)
  expect(rect.right - rect.left).toBeCloseTo(rect.width)
  expect(view.projectPhotoRect(-1)).toBeNull()
  expect(view.projectPhotoRect(1)).toBeNull()
  const scene = driver.render.mock.lastCall[0]
  const camera = driver.render.mock.lastCall[1]
  const mesh = scene.children.find((child) => child.isInstancedMesh)
  const matrix = new Matrix4()
  mesh.getMatrixAt(0, matrix)
  const position = new Vector3().setFromMatrixPosition(matrix).project(camera)
  expect((rect.left + rect.right) / 2).toBeCloseTo(20 + (position.x * 0.5 + 0.5) * 390)
  expect(view.hit((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)).toBe(0)
  view.setHiddenPhoto(0)
  view.draw('tree', 0, 0)
  expect(view.hit((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)).toBe(-1)
  expect(view.projectPhotoRect(0)).toEqual(rect)
  view.setHiddenPhoto(-1)
  view.draw('tree', 0, 0)
  expect(view.hit((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)).toBe(0)
  view.dispose()
})
