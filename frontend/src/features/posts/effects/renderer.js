import {
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
  AdditiveBlending,
  Color,
} from 'three'
import { photoPosition } from './positions'

function paintedTexture(own, size, draw) {
  const surface = document.createElement('canvas')
  surface.width = surface.height = size
  const ctx = surface.getContext('2d')
  if (!ctx) throw new Error('无法创建缩略图画布')
  draw(ctx, size)
  const texture = own(new CanvasTexture(surface))
  texture.colorSpace = SRGBColorSpace
  return texture
}

// 星尘只在首次切入对应布局时生成，旋转时直接变换整个点云。
function decoration(layout, dot, own) {
  const root = new Group()
  const tree = layout === 'tree'
  const palette = (
    tree ? ['#e4fff0', '#ffca76', '#68c697', '#ffe9b0'] : ['#d4e9ff', '#ffaaca', '#c8adff', '#6ba5ff']
  ).map((value) => new Color(value))
  function dust(count, size, opacity, position) {
    const geometry = own(new BufferGeometry())
    const coords = [],
      colors = []
    for (let i = 0; i < count; i++) {
      coords.push(...position(i / count, i))
      colors.push(...palette[i % 4].toArray())
    }
    geometry.setAttribute('position', new Float32BufferAttribute(coords, 3))
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
    root.add(
      new Points(
        geometry,
        own(
          new PointsMaterial({
            size,
            opacity,
            vertexColors: true,
            map: dot,
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
          }),
        ),
      ),
    )
  }
  const noise = () => Math.random() - 0.5
  if (tree) {
    dust(4800, 0.078, 0.68, (t) => {
      const radius = (0.12 + 3.35 * t) * Math.sqrt(Math.random())
      const angle = Math.random() * Math.PI * 2
      return [radius * Math.sin(angle), 3.48 - 6.6 * t, radius * Math.cos(angle)]
    })
    for (const [count, size] of [
      [2200, 0.046],
      [145, 0.205],
    ]) {
      dust(count, size, 0.92, (t) => {
        const angle = 30 * t - 1.4
        const radius = 0.18 + 3.45 * t
        return [radius * Math.sin(angle), 3.46 - 6.55 * t, radius * Math.cos(angle)]
      })
    }
    dust(600, 0.06, 0.56, (t) => [Math.sin(t * 6.28) * 3.2, -3.52 + noise() * 0.06, Math.cos(t * 6.28) * 3.2])
  } else {
    for (const [count, size] of [
      [7600, 0.085],
      [250, 0.25],
    ]) {
      dust(count, size, 0.86, (t, index) => {
        const radius = 5.7 * t
        const angle = radius * 0.94 + ((index % 3) * Math.PI * 2) / 3 + noise() * 0.3
        return [
          radius * Math.sin(angle) + noise() * 0.45,
          noise() * 0.62,
          radius * Math.cos(angle) + noise() * 0.45,
        ]
      })
    }
  }
  return root
}

export function createRenderer(canvas) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true })
  if (!context) throw new Error('当前浏览器或设备不支持 WebGL 2，请返回相册或开启硬件加速后重试。')

  // 获取时就登记，构造中断和正常退出走同一条释放路径。先释放场景，再释放渲染器和上下文。
  const resources = new Set()
  function own(resource) {
    resources.add(resource)
    return resource
  }
  function release(resource) {
    if (resources.delete(resource)) resource.dispose()
  }
  function dispose() {
    const errors = []
    for (const resource of [...resources].reverse()) {
      try {
        release(resource)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, '释放照片渲染资源失败')
  }
  own({
    dispose() {
      if (!context.isContextLost()) context.getExtension('WEBGL_lose_context')?.loseContext()
    },
  })
  try {
    const renderer = own(new WebGLRenderer({ canvas, context, alpha: true, antialias: true }))
    return { ...buildScene(canvas, renderer, own, release), dispose }
  } catch (error) {
    try {
      dispose()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], error.message, { cause: error })
    }
    throw error
  }
}

function buildScene(canvas, renderer, own, release) {
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1, 0.1, 80)
  camera.position.z = 17
  const ray = new Raycaster()
  const plane = own(new PlaneGeometry())
  const frame = own(new MeshBasicMaterial({ color: 0xffcd6d }))
  const focus = new Mesh(plane, frame)
  const dot = paintedTexture(own, 64, (ctx) => {
    const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
    glow.addColorStop(0, '#fff')
    glow.addColorStop(0.22, '#fffe')
    glow.addColorStop(0.47, '#fff5')
    glow.addColorStop(1, '#fff0')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 64, 64)
  })
  const star = paintedTexture(own, 256, (ctx) => {
    ctx.translate(128, 128)
    ctx.shadowColor = '#ffab2b'
    ctx.shadowBlur = 30
    ctx.fillStyle = '#fff1af'
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 38 : 88
      ctx.lineTo(Math.sin((i * Math.PI) / 5) * r, -Math.cos((i * Math.PI) / 5) * r)
    }
    ctx.fill()
    ctx.fill()
  })
  const crown = new Mesh(plane, own(new MeshBasicMaterial({ map: star, transparent: true })))
  crown.position.y = 3.78
  crown.scale.setScalar(1.34)
  const background = own(new BufferGeometry())
  const stars = Array.from({ length: 3600 }, (_, i) => (i % 3 === 2 ? -8 : (Math.random() - 0.5) * 36))
  background.setAttribute('position', new Float32BufferAttribute(stars, 3))
  const sky = new Points(
    background,
    own(new PointsMaterial({ size: 0.09, map: dot, transparent: true, opacity: 0.72 })),
  )
  const orbit = new Group()
  scene.add(sky, orbit, focus, crown)
  const clouds = {}
  let photos = []
  let width = 0,
    height = 0

  function clearPhotos() {
    for (const photo of photos) {
      release(photo.material.map)
      release(photo.material)
      scene.remove(photo)
    }
    photos = []
  }
  function reset(count) {
    clearPhotos()
    for (let index = 0; index < count; index++) {
      const photo = new Mesh(plane, own(new MeshBasicMaterial({ color: 0x53706e })))
      photo.userData.index = index
      photos.push(photo)
      scene.add(photo)
    }
  }
  function thumbnail(index, image) {
    const material = photos[index].material
    const texture = paintedTexture(own, 256, (ctx, size) => {
      ctx.fillStyle = '#fff8e9'
      ctx.fillRect(0, 0, size, size)
      if (!image) {
        ctx.fillStyle = '#98414b'
        ctx.font = 'bold 30px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText('加载失败', 128, 138)
        return
      }
      const side = Math.min(image.width, image.height)
      ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 9, 9, 238, 238)
    })
    release(material.map)
    material.map = texture
    material.needsUpdate = true
  }
  function draw(layout, angle, selected) {
    if (!canvas.clientWidth || !canvas.clientHeight) return
    if (width !== canvas.clientWidth || height !== canvas.clientHeight) {
      width = canvas.clientWidth
      height = canvas.clientHeight
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2, Math.sqrt(3500000 / (width * height))))
      renderer.setSize(width, height, false)
    }
    const tree = layout === 'tree'
    const portrait = width < height
    const aspect = width / height
    // 给最前排的放大照片留边。窄屏只拉高树身，不拉伸相片。
    const sparse = photos.length < 20
    const extent = tree
      ? Math.max(sparse ? 10.8 : 10.1, 8.7 / aspect)
      : portrait
        ? Math.max(14, 12.1 / aspect)
        : Math.max(12.1, 14 / aspect)
    const stretch = tree ? Math.min(1.43, Math.max(1, extent / 10.8)) : 1
    orbit.scale.y = stretch
    crown.position.y = 3.78 * stretch
    camera.aspect = aspect
    camera.fov = (Math.atan(extent / 34) * 360) / Math.PI
    camera.updateProjectionMatrix()
    crown.visible = tree
    const cloud = (clouds[layout] ??= decoration(layout, dot, own))
    if (orbit.children[0] !== cloud) orbit.clear().add(cloud)
    orbit.rotation.set(tree ? 0.09 : 0.65, angle, tree ? 0 : portrait ? 1.32 : 0.33, 'ZXY')
    const size = (tree ? 1.08 : 1.28) * Math.min(1.75, Math.sqrt(36 / photos.length))
    photos.forEach((photo, i) => {
      const { radius, y, angle: phase } = photoPosition(layout, i, photos.length)
      photo.position
        .set(Math.sin(phase) * radius, y * stretch, Math.cos(phase) * radius)
        .applyQuaternion(orbit.quaternion)
      photo.rotation.z = Math.sin(i * 75.3) * 0.105
      photo.scale.setScalar(size * (0.92 + photo.position.z * 0.054))
      if (photo.material.map) photo.material.color.setScalar(Math.min(1, 0.76 + photo.position.z * 0.145))
    })
    const active = photos[selected]
    focus.visible = !!active
    if (active) {
      focus.position.copy(active.position)
      focus.position.z -= 0.006
      focus.rotation.copy(active.rotation)
      focus.scale.copy(active.scale).multiplyScalar(1.08)
    }
    renderer.render(scene, camera)
  }
  function hit(x, y) {
    const bounds = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new Vector2(((x - bounds.left) / bounds.width) * 2 - 1, 1 - ((y - bounds.top) / bounds.height) * 2),
      camera,
    )
    return ray.intersectObjects(photos, false)[0]?.object.userData.index ?? -1
  }
  return { reset, thumbnail, draw, hit }
}
