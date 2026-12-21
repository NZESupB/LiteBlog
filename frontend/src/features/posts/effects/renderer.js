import {
  AdditiveBlending,
  Box2,
  BufferGeometry,
  CanvasTexture,
  Color,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  Raycaster,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import { photoPosition } from './positions'

const capacity = 36
const cellSize = 256
const columns = 6
const atlasSize = columns * cellSize

function surface(size) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const paint = canvas.getContext('2d')
  if (!paint) throw new Error('无法创建缩略图画布')
  return { canvas, paint }
}

function canvasTexture(canvas, own) {
  const texture = own(new CanvasTexture(canvas))
  texture.colorSpace = SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = texture.magFilter = LinearFilter
  return texture
}

function particles(layout, density, own) {
  const tree = layout === 'tree'
  const sky = layout === 'sky'
  const groups = sky
    ? [[600, 0.09, 0.72]]
    : tree
      ? [
          [2200, 0.086, 0.78],
          [900, 0.051, 0.98],
          [110, 0.22, 0.98],
          [280, 0.066, 0.65],
        ]
      : [
          [3200, 0.094, 0.94],
          [160, 0.27, 0.94],
        ]
  const palette = (
    sky
      ? ['#ffffff']
      : tree
        ? ['#e4fff0', '#ffca76', '#68c697', '#ffe9b0']
        : ['#d4e9ff', '#ffaaca', '#c8adff', '#6ba5ff']
  ).map((value) => new Color(value))
  const count = groups.reduce((total, group) => total + Math.round(group[0] * density), 0)
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const sizes = new Float32Array(count)
  const alphas = new Float32Array(count)
  let offset = 0
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const [baseCount, size, alpha] = groups[groupIndex]
    const groupCount = Math.round(baseCount * density)
    for (let index = 0; index < groupCount; index++, offset++) {
      const progress = index / groupCount
      let radius, angle, height
      if (sky) {
        positions[offset * 3] = (Math.random() - 0.5) * 36
        positions[offset * 3 + 1] = (Math.random() - 0.5) * 36
        positions[offset * 3 + 2] = -8
      } else {
        if (tree) {
          radius =
            groupIndex === 0
              ? (0.12 + 3.35 * progress) * Math.sqrt(Math.random())
              : groupIndex === 3
                ? 3.2
                : 0.18 + 3.45 * progress
          angle =
            groupIndex === 0
              ? Math.random() * Math.PI * 2
              : groupIndex === 3
                ? progress * Math.PI * 2
                : 30 * progress - 1.4
          height =
            groupIndex === 3
              ? -3.52 + (Math.random() - 0.5) * 0.06
              : groupIndex === 0
                ? 3.48 - 6.6 * progress
                : 3.46 - 6.55 * progress
        } else {
          radius = 5.7 * progress
          angle = radius * 0.94 + ((index % 3) * Math.PI * 2) / 3 + (Math.random() - 0.5) * 0.3
          height = (Math.random() - 0.5) * 0.62
        }
        positions[offset * 3] = radius * Math.sin(angle) + (tree ? 0 : (Math.random() - 0.5) * 0.45)
        positions[offset * 3 + 1] = height
        positions[offset * 3 + 2] = radius * Math.cos(angle) + (tree ? 0 : (Math.random() - 0.5) * 0.45)
      }
      const color = palette[offset % palette.length]
      colors[offset * 3] = color.r
      colors[offset * 3 + 1] = color.g
      colors[offset * 3 + 2] = color.b
      sizes[offset] = size
      alphas[offset] = alpha
    }
  }
  const geometry = own(new BufferGeometry())
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('aColor', new Float32BufferAttribute(colors, 3))
  geometry.setAttribute('aSize', new Float32BufferAttribute(sizes, 1))
  geometry.setAttribute('aAlpha', new Float32BufferAttribute(alphas, 1))
  const material = own(
    new ShaderMaterial({
      uniforms: { pointScale: { value: 1 } },
      vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      uniform float pointScale;
      varying vec3 tint;
      varying float alpha;
      void main() {
        vec4 center = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * center;
        gl_PointSize = aSize * pointScale / max(0.1, -center.z);
        tint = aColor;
        alpha = aAlpha;
      }`,
      fragmentShader: `
      varying vec3 tint;
      varying float alpha;
      void main() {
        vec2 center = gl_PointCoord - 0.5;
        float radius = dot(center, center);
        if (radius > 0.25) discard;
        gl_FragColor = vec4(tint, alpha * exp(-radius * 18.0));
        #include <colorspace_fragment>
      }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  )
  return new Points(geometry, material)
}

export function createRenderer(canvas) {
  const options = {
    alpha: false,
    antialias: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
  }
  const context = canvas.getContext('webgl2', options)
  if (!context) throw new Error('当前浏览器或设备不支持 WebGL 2，请返回相册或开启硬件加速后重试。')
  const resources = new Set()
  function own(resource) {
    resources.add(resource)
    return resource
  }
  function dispose() {
    const errors = []
    for (const resource of [...resources].reverse()) {
      resources.delete(resource)
      try {
        resource.dispose()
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
    const renderer = own(new WebGLRenderer({ canvas, context, ...options }))
    return { ...buildScene(canvas, renderer, own), dispose }
  } catch (error) {
    try {
      dispose()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], error.message, { cause: error })
    }
    throw error
  }
}

function buildScene(canvas, renderer, own) {
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1, 0.1, 80)
  camera.position.z = 17
  const plane = own(new PlaneGeometry())
  const focus = new Mesh(plane, own(new MeshBasicMaterial({ color: 0xffcd6d })))
  const star = surface(256)
  star.paint.translate(128, 128)
  star.paint.shadowColor = '#ffab2b'
  star.paint.shadowBlur = 30
  star.paint.fillStyle = '#fff1af'
  for (let index = 0; index < 10; index++) {
    const radius = index % 2 ? 38 : 88
    star.paint.lineTo(Math.sin((index * Math.PI) / 5) * radius, -Math.cos((index * Math.PI) / 5) * radius)
  }
  star.paint.fill()
  star.paint.fill()
  const crown = new Mesh(
    plane,
    own(
      new MeshBasicMaterial({
        map: canvasTexture(star.canvas, own),
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    ),
  )
  crown.renderOrder = 2
  crown.scale.setScalar(1.34)
  const backgroundMaterial = own(
    new ShaderMaterial({
      uniforms: { galaxy: { value: 0 }, aspect: { value: 1 } },
      vertexShader: `varying vec2 screenUv; void main() { screenUv = uv; gl_Position = vec4(position.xy * 2.0, 1.0, 1.0); }`,
      fragmentShader: `
      uniform float galaxy;
      uniform float aspect;
      varying vec2 screenUv;
      void main() {
        vec2 center = screenUv - vec2(0.5, mix(0.38, 0.5, galaxy));
        center.x *= min(aspect, 1.6);
        float distance = clamp(length(center) * 1.65, 0.0, 1.0);
        vec3 inner = mix(vec3(0.071, 0.278, 0.243), vec3(0.235, 0.192, 0.361), galaxy);
        vec3 middle = mix(vec3(0.024, 0.153, 0.161), vec3(0.094, 0.114, 0.247), galaxy);
        vec3 outer = mix(vec3(0.016, 0.059, 0.086), vec3(0.027, 0.043, 0.110), galaxy);
        gl_FragColor = vec4(mix(mix(inner, middle, smoothstep(0.0, 0.55, distance)), outer, smoothstep(0.4, 1.0, distance)), 1.0);
      }`,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }),
  )
  const backdrop = new Mesh(plane, backgroundMaterial)
  backdrop.matrixAutoUpdate = false
  backdrop.matrixWorldAutoUpdate = false
  backdrop.matrixWorld.identity()
  backdrop.updateMatrix = () => {}
  backdrop.updateMatrixWorld = () => {}
  backdrop.frustumCulled = false
  backdrop.renderOrder = -1
  const atlas = surface(atlasSize)
  const texture = canvasTexture(atlas.canvas, own)
  const material = own(new MeshBasicMaterial({ map: texture }))
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute vec2 aCell;\n${shader.vertexShader}`.replace(
      '#include <uv_vertex>',
      '#include <uv_vertex>\nvMapUv = (uv * (254.0 / 256.0) + vec2(1.0 / 256.0) + aCell) / 6.0;',
    )
  }
  const photoPlane = own(new PlaneGeometry(1, 1, 1, 1))
  const cells = new Float32Array(capacity * 2)
  for (let index = 0; index < capacity; index++) {
    cells[index * 2] = index % columns
    cells[index * 2 + 1] = columns - 1 - Math.floor(index / columns)
  }
  photoPlane.setAttribute('aCell', new InstancedBufferAttribute(cells, 2))
  const photos = own(new InstancedMesh(photoPlane, material, capacity))
  photos.frustumCulled = false
  const orbit = new Group()
  scene.add(backdrop, orbit, photos, focus, crown)
  const clouds = {}
  const bases = { tree: new Float32Array(capacity * 3), galaxy: new Float32Array(capacity * 3) }
  const tilts = new Float32Array(capacity * 2)
  const centers = new Float32Array(capacity * 3)
  const sizes = new Float32Array(capacity)
  const loaded = new Uint8Array(capacity)
  const dirty = new Set()
  const transform = new Object3D()
  const tint = new Color()
  const pointer = new Vector2()
  const projected = new Vector3()
  const region = new Box2(new Vector2(), new Vector2())
  const destination = new Vector2()
  const ray = new Raycaster()
  const intersections = []
  let count = 0,
    width = 0,
    height = 0,
    dpr = 1,
    stretch = 1,
    density = 1
  let bounds = { left: 0, top: 0, width: 0, height: 0 }
  let projectionDirty = true,
    transformsDirty = true,
    currentLayout,
    currentAngle,
    hiddenPhoto = -1
  const skies = {}
  let activeSky

  function resize(nextWidth, nextHeight) {
    bounds = canvas.getBoundingClientRect()
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
    const mobile = Math.min(nextWidth, nextHeight) <= 680 || coarse
    const nextDensity = mobile ? 0.45 : 0.7
    const nextDpr = Math.min(
      window.devicePixelRatio || 1,
      mobile ? 1.5 : 1.75,
      Math.sqrt((mobile ? 1100000 : 1800000) / Math.max(1, nextWidth * nextHeight)),
    )
    if (nextWidth === width && nextHeight === height && nextDpr === dpr && density === nextDensity) return
    width = nextWidth
    height = nextHeight
    dpr = nextDpr
    density = nextDensity
    if (width > 0 && height > 0) {
      renderer.setPixelRatio(dpr)
      renderer.setSize(width, height, false)
    }
    projectionDirty = true
  }
  function reset(nextCount) {
    if (!Number.isInteger(nextCount) || nextCount < 0 || nextCount > capacity)
      throw new RangeError('照片数量必须在 0 到 36 之间')
    count = nextCount
    photos.count = count
    hiddenPhoto = -1
    loaded.fill(0)
    dirty.clear()
    for (let index = 0; index < count; index++) {
      const left = (index % columns) * cellSize
      const top = Math.floor(index / columns) * cellSize
      atlas.paint.fillStyle = '#53706e'
      atlas.paint.fillRect(left, top, cellSize, cellSize)
      dirty.add(index)
    }
    for (let index = 0; index < count; index++) {
      for (const layout of ['tree', 'galaxy']) {
        const point = photoPosition(layout, index, count)
        bases[layout][index * 3] = Math.sin(point.angle) * point.radius
        bases[layout][index * 3 + 1] = point.y
        bases[layout][index * 3 + 2] = Math.cos(point.angle) * point.radius
      }
      const tilt = (Math.sin(index * 75.3) * 0.105) / 2
      tilts[index * 2] = Math.sin(tilt)
      tilts[index * 2 + 1] = Math.cos(tilt)
    }
    projectionDirty = true
    transformsDirty = true
  }
  function thumbnail(index, image) {
    if (index < 0 || index >= count) return
    const left = (index % columns) * cellSize
    const top = Math.floor(index / columns) * cellSize
    const paint = atlas.paint
    paint.fillStyle = '#fff8e9'
    paint.fillRect(left, top, cellSize, cellSize)
    if (image) {
      const side = Math.min(image.width, image.height)
      paint.drawImage(
        image,
        (image.width - side) / 2,
        (image.height - side) / 2,
        side,
        side,
        left + 9,
        top + 9,
        238,
        238,
      )
    } else {
      paint.fillStyle = '#98414b'
      paint.font = 'bold 30px sans-serif'
      paint.textAlign = 'center'
      paint.fillText('加载失败', left + 128, top + 138)
    }
    loaded[index] = 1
    dirty.add(index)
    transformsDirty = true
  }
  function upload() {
    if (!dirty.size) return
    renderer.initTexture(texture)
    let uploaded = 0
    for (const index of dirty) {
      const left = (index % columns) * cellSize
      const top = Math.floor(index / columns) * cellSize
      // 画布纹理默认 flipY，copyTextureToTexture 的源区域同样按翻转后的行号读取。
      const flippedTop = atlasSize - top - cellSize
      region.min.set(left, flippedTop)
      region.max.set(left + cellSize, flippedTop + cellSize)
      destination.set(left, flippedTop)
      renderer.copyTextureToTexture(texture, texture, region, destination)
      dirty.delete(index)
      if (++uploaded === 2) break
    }
  }
  function draw(layout, angle, selected) {
    if (width <= 0 || height <= 0) return
    const tree = layout === 'tree'
    const portrait = width < height
    const aspect = width / height
    const layoutChanged = currentLayout !== layout
    if (projectionDirty || layoutChanged) {
      const extent = tree
        ? Math.max(count < 20 ? 10.8 : 10.1, 8.7 / aspect)
        : portrait
          ? Math.max(14, 12.1 / aspect)
          : Math.max(12.1, 14 / aspect)
      stretch = tree ? Math.min(1.43, Math.max(1, extent / 10.8)) : 1
      orbit.scale.y = stretch
      crown.position.y = 3.78 * stretch
      camera.aspect = aspect
      camera.fov = (Math.atan(extent / 34) * 360) / Math.PI
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
      backgroundMaterial.uniforms.aspect.value = aspect
      backgroundMaterial.uniforms.galaxy.value = tree ? 0 : 1
      projectionDirty = false
      transformsDirty = true
    }
    const sky = (skies[density] ??= particles('sky', density, own))
    if (activeSky !== sky) {
      if (activeSky) scene.remove(activeSky)
      scene.add(sky)
      activeSky = sky
    }
    const cloud = (clouds[`${layout}:${density}`] ??= particles(layout, density, own))
    if (orbit.children[0] !== cloud) orbit.clear().add(cloud)
    sky.material.uniforms.pointScale.value = cloud.material.uniforms.pointScale.value =
      (height * dpr * 0.5) / Math.tan((camera.fov * Math.PI) / 360)
    crown.visible = tree
    if (transformsDirty || layoutChanged || currentAngle !== angle) {
      orbit.rotation.set(tree ? 0.09 : 0.65, angle, tree ? 0 : portrait ? 1.32 : 0.33, 'ZXY')
      const size = (tree ? 1.08 : 1.28) * Math.min(1.75, Math.sqrt(36 / Math.max(1, count)))
      const base = bases[layout]
      for (let index = 0; index < count; index++) {
        transform.position
          .set(base[index * 3], base[index * 3 + 1] * stretch, base[index * 3 + 2])
          .applyQuaternion(orbit.quaternion)
        transform.quaternion.set(0, 0, tilts[index * 2], tilts[index * 2 + 1])
        const scale = size * (0.92 + transform.position.z * 0.054)
        centers[index * 3] = transform.position.x
        centers[index * 3 + 1] = transform.position.y
        centers[index * 3 + 2] = transform.position.z
        sizes[index] = scale
        transform.scale.setScalar(index === hiddenPhoto ? 0 : scale)
        transform.updateMatrix()
        photos.setMatrixAt(index, transform.matrix)
        tint.setScalar(loaded[index] ? Math.min(1, 0.76 + transform.position.z * 0.145) : 1)
        photos.setColorAt(index, tint)
      }
      photos.instanceMatrix.needsUpdate = true
      if (photos.instanceColor) photos.instanceColor.needsUpdate = true
      photos.boundingSphere = null
      transformsDirty = false
      currentAngle = angle
    }
    currentLayout = layout
    focus.visible = selected >= 0 && selected < count && selected !== hiddenPhoto
    if (focus.visible) {
      focus.position.set(centers[selected * 3], centers[selected * 3 + 1], centers[selected * 3 + 2] - 0.006)
      focus.quaternion.set(0, 0, tilts[selected * 2], tilts[selected * 2 + 1])
      focus.scale.setScalar(sizes[selected] * 1.08)
    }
    upload()
    renderer.render(scene, camera)
    return dirty.size > 0
  }
  function hit(clientX, clientY) {
    if (width <= 0 || height <= 0 || !bounds.width || !bounds.height) return -1
    pointer.set(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      1 - ((clientY - bounds.top) / bounds.height) * 2,
    )
    ray.setFromCamera(pointer, camera)
    intersections.length = 0
    photos.updateMatrixWorld()
    ray.intersectObject(photos, false, intersections)
    return intersections.find((intersection) => intersection.instanceId !== hiddenPhoto)?.instanceId ?? -1
  }
  function projectPhotoRect(index) {
    if (
      index < 0 ||
      index >= count ||
      width <= 0 ||
      height <= 0 ||
      !bounds.width ||
      !bounds.height ||
      !currentLayout
    )
      return null
    projected.set(centers[index * 3], centers[index * 3 + 1], centers[index * 3 + 2])
    const depth = camera.position.z - projected.z
    if (depth <= 0.5) return null
    projected.project(camera)
    if (Math.abs(projected.x) > 1.15 || Math.abs(projected.y) > 1.15) return null
    const centerX = bounds.left + (projected.x * 0.5 + 0.5) * bounds.width
    const centerY = bounds.top + (0.5 - projected.y * 0.5) * bounds.height
    const size = Math.min(
      Math.min(bounds.width, bounds.height) * 0.55,
      Math.max(40, (sizes[index] * bounds.height) / (2 * depth * Math.tan((camera.fov * Math.PI) / 360))),
    )
    return {
      left: centerX - size / 2,
      top: centerY - size / 2,
      width: size,
      height: size,
      right: centerX + size / 2,
      bottom: centerY + size / 2,
    }
  }
  function setHiddenPhoto(index) {
    if (hiddenPhoto === index) return
    hiddenPhoto = index
    transformsDirty = true
  }
  return { resize, reset, thumbnail, draw, hit, projectPhotoRect, setHiddenPhoto }
}
