import { animatePresence, disposeAnimations } from './motion.js'

// 仅写作容器的液态变形允许自定义物理与材质插值，普通显隐不使用此控制器。
// 临界阻尼的解析解：更新目标时保留当前位移与速度，不依赖固定时长过渡。
export function stepSpring(position, velocity, target, seconds, response = .32) {
  const omega = 2 * Math.PI / response
  const displacement = position - target
  const b = velocity + omega * displacement
  const decay = Math.exp(-omega * seconds)
  return {
    position: target + (displacement + b * seconds) * decay,
    velocity: (velocity - omega * b * seconds) * decay,
  }
}

// Apple 的滚动投影公式：释放时把当前速度换算成预计会到达的位置。
export function projectMomentum(initialVelocity, decelerationRate = .998) {
  const rate = Math.min(.9999, Math.max(.9, Number(decelerationRate) || .998))
  return (Number(initialVelocity) || 0) / 1000 * rate / (1 - rate)
}

function reducedMotionValue(source) {
  if (typeof source === 'function') return Boolean(source())
  if (typeof source === 'boolean') return source
  if (source && typeof source.matches === 'boolean') return source.matches
  return Boolean(globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
}

// 通用可中断弹簧。retarget() 永远从当前 presentation value 继续，
// stop() 只停帧而不改当前位置，适合手势接管和快速反向操作。
export function createSpringController({
  value = 0,
  target = value,
  response = .34,
  reducedMotion = null,
  onUpdate = () => {},
  onRest = () => {},
} = {}) {
  let position = Number(value) || 0
  let velocity = 0
  let destination = Number(target) || 0
  let stiffness = Number(response) > 0 ? Number(response) : .34
  let frame = 0
  let previousTime = 0
  let disposed = false
  let resting = position === destination

  const notify = () => onUpdate(position, velocity, destination)
  const finish = () => {
    if (resting) return
    position = destination
    velocity = 0
    resting = true
    notify()
    onRest(destination)
  }
  const tick = (time) => {
    frame = 0
    if (disposed) return
    if (reducedMotionValue(reducedMotion)) {
      finish()
      return
    }
    // 上限放宽到 200ms:弹簧是解析解,大 dt 也稳;卡到 50ms 会让掉帧的设备把动画整体拉长
    // (真机上就是「明明设了 0.3s 却慢慢收」)。只有后台回来这种超长间隔才夹一下。
    const seconds = previousTime ? Math.min(.2, Math.max(0, (time - previousTime) / 1000)) : 0
    previousTime = time
    const next = stepSpring(position, velocity, destination, seconds, stiffness)
    position = next.position
    velocity = next.velocity
    notify()
    // 残差与速度都足够小就落定。变形层的位移误差会被换算成不到 1px 的几何差,肉眼不可见,
    // 但阈值咬太紧会让最后一段「慢慢爬」的尾巴拖住收尾(手机上是可感知的延迟)。
    if (Math.abs(position - destination) < .5 && Math.abs(velocity) < 12) {
      finish()
      return
    }
    frame = globalThis.requestAnimationFrame(tick)
  }
  const schedule = () => {
    if (frame || disposed) return
    // 下一帧先画起点，再开始累计真实时间。首次挂载可能被表单渲染和懒加载拖住，
    // 若从调用时刻计时，用户看到的第一帧会直接越过很长一段动画。
    previousTime = 0
    frame = globalThis.requestAnimationFrame(tick)
  }
  const retarget = (nextTarget, nextVelocity = null) => {
    destination = Number(nextTarget) || 0
    if (nextVelocity !== null && Number.isFinite(Number(nextVelocity))) velocity = Number(nextVelocity)
    resting = false
    if (reducedMotionValue(reducedMotion)) {
      finish()
      return
    }
    schedule()
  }
  const stop = () => {
    if (frame) globalThis.cancelAnimationFrame(frame)
    frame = 0
    previousTime = 0
  }
  const set = (nextPosition, nextVelocity = 0) => {
    stop()
    position = Number(nextPosition) || 0
    velocity = Number(nextVelocity) || 0
    destination = position
    resting = true
    notify()
  }
  // 布局重排(键盘、旋屏)专用:换目标或按比例挪位置时**不重置帧与 previousTime**。
  // 走 set()+retarget() 会取消当前帧再重排时间基准,键盘一次升降能触发十几次 resize,
  // 攒起来就是动画中途「卡住一下」——那一下正好停在粉色表面,看起来像闪了个红框。
  const adjust = (nextPosition, nextTarget) => {
    position = Number(nextPosition) || 0
    destination = Number(nextTarget) || 0
    resting = false
    if (!frame && !disposed) schedule()
  }
  notify()
  return {
    /** 换目标：从当前位置与速度继续（可选覆盖速度），不跳变。 */
    retarget,
    /** 停帧：位置原地保留，供手势接管。 */
    stop,
    /** 硬放置：位置与速度直接设为给定值并静止，用于手势松手后交还弹簧。 */
    set,
    /** 重排软调整：键盘/旋屏改几何时按新量程改写位置与目标，不重置帧与时间基准。 */
    adjust,
    // 展开与收起可以给不同节奏:换 response 只影响后续帧,当前位移与速度不变。
    setResponse(next) { if (Number(next) > 0) stiffness = Number(next) },
    getValue: () => position,
    getVelocity: () => velocity,
    getTarget: () => destination,
    isAnimating: () => Boolean(frame),
    dispose() {
      disposed = true
      stop()
    },
  }
}


export function shouldDismiss(position, velocity, height) {
  // 0.99 的指数衰减投影；明显向上反拉时回到展开态。
  const projected = position + projectMomentum(velocity, .99)
  return velocity > -80 && position > 0 && projected > Math.min(180, height * .28)
}

const clamp01 = (value) => value < 0 ? 0 : value > 1 ? 1 : value
const lerp = (from, to, ratio) => from + (to - from) * ratio
// 几何由弹簧连续驱动；材质透明度只在各阶段内平滑变化，避免分段线性衔接出现顿挫。
function smoothStep(value) { const ratio = clamp01(value); return ratio * ratio * (3 - 2 * ratio) }
function lengthPx(value) { const number = Number.parseFloat(value); return Number.isFinite(number) ? number : 0 }

// 进度 ratio：0 = 面板完全展开，1 = 收回到触发元素。每段材质在 [完全显现, 开始显现] 区间内淡入，
// 比开始值更靠近触发元素时为 0、比完全值更靠近面板时为 1。
const MATERIAL_FADE = Object.freeze({
  glass: [.6, .95], // 离开触发元素就开始透明成玻璃，滑到 60% 处玻璃完全成形
  paper: [.04, .2], // 最后 20% 才凝成实心纸面
  content: [.04, .18], // 面板内容比纸面再晚一点出现
})
const fadeIn = ([full, start], ratio) => smoothStep((start - ratio) / (start - full))
// 触发元素实色 → 透明液态玻璃（滑行时能看见底下内容）→ 最后一段凝成纸面，内容最后淡入。
export function morphMaterial(ratio) {
  const glass = fadeIn(MATERIAL_FADE.glass, ratio)
  const paper = fadeIn(MATERIAL_FADE.paper, ratio)
  return { glassOpacity: glass * (1 - paper), paper, content: fadeIn(MATERIAL_FADE.content, ratio), fillAlpha: 1 - glass }
}
const ORIGIN_HIDDEN_AFTER = .04 // 变形层离开触发元素超过这点就由它顶替触发元素
const MORPH_ACTIVE_ABOVE = .002 // 低于此进度视为已展开，表面交还面板本体
const CONTENT_RISE_PX = 12 // 内容入场时从下方升起的距离
const CONTENT_FOLLOW = .6 // 收起/拖动时内容跟随位移的比例
const CONTENT_FOLLOW_MAX_PX = 96
const RUBBER_BAND_PX = 80 // 向上拖过展开位置时的阻力系数
const rubberBand = (value) => value >= 0 ? value : value * RUBBER_BAND_PX / (RUBBER_BAND_PX + Math.abs(value))
// 收起量程按面板高度取 30%，夹在 120–320px：太短拖一下就关，太长要拖很远。
const spanForHeight = (height) => Math.min(320, Math.max(120, height * .3))

export function attachSheetMotion(dialog, overlay, handle, onClose, { origin = null } = {}) {
  const mobile = window.matchMedia('(max-width: 559px)')
  const coarse = window.matchMedia('(pointer: coarse)')
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  // ---------- 容器变形(液态展开) ----------
  // 面板从触发元素的位置长出来、关闭时收回同一处,桌面与移动端同一条路径。尺寸、圆角与
  // 材质全部由一块没有子节点的圆角矩形承担,面板本体不缩放、内容按进度淡入:文字不会被
  // 非等比拉伸,面板事后随内容改高也不会跟变形层错位 —— 静止时表面交还给面板本体。
  const originNode = origin?.isConnected ? origin : null
  if (!originNode) {
    animatePresence(dialog, true, { className: 'dialog-presence' })
    return {
      close() { return animatePresence(dialog, false, { className: 'dialog-presence', onComplete: onClose }) },
      dispose() { disposeAnimations(dialog) },
    }
  }
  const morph = document.createElement('div')
  // 遮罩独立成一层，进度只改它的 opacity（可走合成器）；在带 backdrop-filter 的全屏
  // 遮罩本体上逐帧改 background-color 会让整屏重新栅格化。
  const scrim = document.createElement('div')
  // 大投影单独一层，钉在面板的静止几何上，只随纸面淡入改 opacity。投影只需栅格化一次；
  // 若跟着变形层每帧改尺寸，就得每帧重画一块带大模糊半径的阴影。
  const shadow = document.createElement('div')
  const base = { left: 0, top: 0 }
  let restRect = null
  let originRect = null
  let restRadius = [0, 0, 0, 0]
  let morphActive = false
  let triggerFill = null
  {
    morph.className = 'composer-morph'
    morph.setAttribute('aria-hidden', 'true')
    // 触发元素自己的底色:起点必须和它一模一样(那一刻它就压在触发元素上)。
    const fill = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\)$/.exec(getComputedStyle(originNode).backgroundColor || '')
    if (fill && (fill[4] === undefined || Number(fill[4]) > 0)) triggerFill = fill.slice(1, 4).map(Number)
    morph.style.background = triggerFill ? `rgb(${triggerFill.join(', ')})` : 'var(--accent)'
    // 先收起来:减少动态时不会有人把它摆出来,留在原地会是个没尺寸的色块。
    morph.style.display = 'none'
    overlay.appendChild(morph)
    shadow.className = 'composer-morph-shadow'
    shadow.setAttribute('aria-hidden', 'true')
    shadow.style.display = 'none'
    overlay.insertBefore(shadow, morph)
    scrim.className = 'composer-scrim'
    scrim.setAttribute('aria-hidden', 'true')
    overlay.appendChild(scrim)
    overlay.classList.toggle('has-scrim', true)
  }
  // 收起目标位移与进度量程共用一份缓存。面板高度随内容变化时先保留旧量程下的进度，
  // 再更新量程和几何；实时读取新高度会让同一个 position 对应不同进度，画面因此倒退。
  const spanFor = () => spanForHeight(dialog.offsetHeight)
  let span = spanFor()
  const distance = () => span
  // 宽屏触屏(iPad 横屏等)展开时给材质变化更多时间,避免桌面布局下显得生硬;收起仍保持快速。
  const response = (closing) => closing ? .3 : coarse.matches && !mobile.matches ? .42 : .3
  let position = reduced.matches ? 0 : distance()
  let velocity = 0
  let pointer = null
  let disposed = false
  // 变形层绝对定位在遮罩层里:遮罩带 backdrop-filter,可能是 fixed 后代的包含块,
  // 因此几何统一换算成相对遮罩层左上角的坐标,视觉视口偏移时也不会错位。
  function relative(rect) {
    return { left: rect.left - base.left, top: rect.top - base.top, width: rect.width, height: rect.height }
  }
  function measure() {
    const overlayRect = overlay.getBoundingClientRect()
    base.left = overlayRect.left
    base.top = overlayRect.top
    const dialogRect = dialog.getBoundingClientRect()
    if (dialogRect.width && dialogRect.height) restRect = relative(dialogRect)
    if (originNode.isConnected) originRect = relative(originNode.getBoundingClientRect())
    const style = getComputedStyle(dialog)
    restRadius = [
      style.borderTopLeftRadius, style.borderTopRightRadius,
      style.borderBottomRightRadius, style.borderBottomLeftRadius,
    ].map(lengthPx)
    if (restRect) {
      shadow.style.transform = `translate3d(${restRect.left}px, ${restRect.top}px, 0)`
      shadow.style.width = `${restRect.width}px`
      shadow.style.height = `${restRect.height}px`
      shadow.style.borderRadius = restRadius.map((radius) => `${radius}px`).join(' ')
    }
  }
  // 内容的透明度与位移直接写在面板的直接子节点上(opacity/translate 不继承)。早期写在遮罩上的
  // 可继承 CSS 变量会让整个表单子树每帧重算样式。
  function setContent(opacity, shift) {
    for (const child of dialog.children || []) {
      child.style.opacity = opacity
      child.style.translate = shift
    }
  }
  function setMorphActive(active) {
    if (morphActive === active) return
    morphActive = active
    if (active) measure()
    overlay.classList.toggle('morph', active)
    morph.style.display = active ? '' : 'none'
    shadow.style.display = morph.style.display
    if (!active) {
      originNode.classList.remove('composer-origin-hidden')
      setContent('', '')
    }
  }
  function renderMorph(progress) {
    if (!restRect || !originRect) return
    const ratio = clamp01(progress)
    // 收到触发元素时四角收成胶囊,展开途中再各自回到面板原本的圆角。
    const pill = Math.min(originRect.width, originRect.height) / 2
    // 位置走 translate3d(合成器可直接位移);尺寸仍写 width/height——非等比 scale 会拉花圆角与投影,
    // 而变形层是无子节点的绝对定位元素,尺寸变化引起的布局只限于它自身。
    morph.style.transform = `translate3d(${lerp(restRect.left, originRect.left, ratio)}px, ${lerp(restRect.top, originRect.top, ratio)}px, 0)`
    morph.style.width = `${lerp(restRect.width, originRect.width, ratio)}px`
    morph.style.height = `${lerp(restRect.height, originRect.height, ratio)}px`
    morph.style.borderRadius = restRadius.map((radius) => `${lerp(radius, pill, ratio)}px`).join(' ')
    const material = morphMaterial(ratio)
    morph.style.setProperty('--morph-glass-opacity', String(material.glassOpacity))
    morph.style.setProperty('--morph-paper', String(material.paper))
    // 投影与纸面同步凝出：滑行途中只有玻璃内描边，纸面成形时投影在静止位置淡入。
    shadow.style.opacity = String(material.paper)
    if (triggerFill) morph.style.background = `rgba(${triggerFill[0]}, ${triggerFill[1]}, ${triggerFill[2]}, ${material.fillAlpha.toFixed(3)})`
    // 内容比表面晚一步:入场时从下方升上来,收起/拖动时跟着位移下沉(限幅,免得甩出去)。
    const shift = (1 - material.content) * CONTENT_RISE_PX + Math.min(position * CONTENT_FOLLOW, CONTENT_FOLLOW_MAX_PX)
    setContent(String(material.content), `0 ${shift}px`)
    originNode.classList.toggle('composer-origin-hidden', ratio > ORIGIN_HIDDEN_AFTER)
  }

  function render() {
    const progress = clamp01(position / Math.max(1, distance()))
    setMorphActive(progress > MORPH_ACTIVE_ABOVE)
    if (morphActive) renderMorph(progress)
    scrim.style.opacity = String(1 - progress)
  }
  const spring = createSpringController({
    value: position,
    target: 0,
    response: response(false),
    reducedMotion: () => reduced.matches,
    onUpdate(nextPosition, nextVelocity) {
      if (disposed) return
      position = nextPosition
      velocity = nextVelocity
      render()
    },
    onRest(nextTarget) {
      if (nextTarget > 0 && !disposed) onClose()
    },
  })
  function animate(next, nextVelocity = null) {
    if (disposed) return
    spring.retarget(next, nextVelocity)
  }
  function close() {
    pointer = null
    collapseTo(distance())
  }
  // 收起统一走 collapseTo():先按收起挡位设好 response 再定目标,避免第一帧还用着上一段的节奏。
  function collapseTo(target, nextVelocity = null) {
    spring.setResponse(response(true))
    animate(target, nextVelocity)
  }
  const samples = []
  function sample(event) {
    samples.push({ y: event.clientY, time: event.timeStamp })
    while (samples.length > 1 && event.timeStamp - samples[0].time > 100) samples.shift()
  }
  function down(event) {
    if (!mobile.matches || pointer || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    spring.stop()
    position = spring.getValue()
    velocity = spring.getVelocity()
    pointer = { id: event.pointerId, y: event.clientY, position, moved: false }
    samples.length = 0
    sample(event)
    try { handle.setPointerCapture(event.pointerId) } catch {}
  }
  function move(event) {
    if (pointer?.id !== event.pointerId) return
    const delta = event.clientY - pointer.y
    pointer.moved ||= Math.abs(delta) > 8
    const next = pointer.position + delta
    // 向上到边界后逐渐增加阻力，抓取位置始终相对当前画面。
    position = rubberBand(next)
    sample(event)
    render()
  }
  function end(event) {
    if (pointer?.id !== event.pointerId) return
    if (event.type !== 'pointerup') {
      pointer = null
      velocity = 0
      // 拖动只改了本地 position;先把弹簧放到手指松开的位置,再接着回弹,否则第一帧跳回按下处。
      spring.set(position, 0)
      animate(0)
      return
    }
    const moved = pointer.moved
    sample(event)
    const elapsed = event.timeStamp - samples[0].time
    velocity = elapsed > 0 ? Math.max(-3000, Math.min(3000, (event.clientY - samples[0].y) / elapsed * 1000)) : 0
    pointer = null
    try { handle.releasePointerCapture(event.pointerId) } catch {}
    spring.set(position, velocity)
    if (!moved || shouldDismiss(position, velocity, dialog.offsetHeight)) collapseTo(distance(), velocity)
    else animate(0, velocity)
  }
  // 键盘弹出/收起、旋屏都会改面板与触发元素的几何。这里只重新量一遍再把动画接回去:
  // 直接跳到终点会吃掉入场动画,直接收尾会让「输入法起来时点 × 」没有收回动画。
  let resizedFrame = 0
  function resized() {
    pointer = null
    // 视口尺寸是下一帧才写进 CSS 变量的(attachComposerViewport 自己排了一帧),
    // 所以这里也等一帧再量:既量到重排后的几何,又把输入法一次升降里的十几个 resize 合成一次。
    if (resizedFrame) return
    resizedFrame = globalThis.requestAnimationFrame(() => {
      resizedFrame = 0
      if (disposed) return
      const closing = spring.getTarget() > 0
      const ratio = clamp01(position / Math.max(1, distance()))
      measure()
      span = spanFor()
      // 只按新几何换算进度与目标,当前的位移、速度与动画帧都原样接着走。
      spring.adjust(ratio * distance(), closing ? distance() : 0)
    })
  }
  function keyboardClick(event) { if (event.detail === 0) close() }
  handle.addEventListener('pointerdown', down)
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
  handle.addEventListener('lostpointercapture', end)
  handle.addEventListener('click', keyboardClick)
  window.addEventListener('resize', resized)
  // React 表单随后挂载、媒体增删和输入内容都会改变面板高度，不只 window resize。
  const sizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(resized) : null
  sizeObserver?.observe(dialog)
  render()
  animate(0)
  return {
    close,
    dispose() {
      disposed = true
      if (resizedFrame) globalThis.cancelAnimationFrame(resizedFrame)
      resizedFrame = 0
      spring.dispose()
      sizeObserver?.disconnect()
      originNode.classList.remove('composer-origin-hidden')
      overlay.classList.remove('morph')
      overlay.classList.remove('has-scrim')
      setContent('', '')
      morph.remove()
      scrim.remove()
      shadow.remove()
      window.removeEventListener('resize', resized)
      handle.removeEventListener('pointerdown', down)
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      handle.removeEventListener('lostpointercapture', end)
      handle.removeEventListener('click', keyboardClick)
    },
  }
}
