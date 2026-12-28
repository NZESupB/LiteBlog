// 常规交互唯一动效入口；插值、时间轴和底层动画执行统一交给本地 Motion。
const owners = new WeakMap()
const presences = new WeakMap()
const collapses = new WeakMap()
const running = new Set()
let preference
export const motionEasing = Object.freeze({
  out: Object.freeze([0.23, 1, 0.32, 1]),
  move: Object.freeze([0.77, 0, 0.175, 1]),
  expand: Object.freeze([0.22, 1.24, 0.36, 1]),
  fadeInFast: Object.freeze([0.2, 0, 0, 1]),
  collapse: Object.freeze([0.36, -0.18, 0.28, 1]),
  fadeOutLate: Object.freeze([0.7, 0, 1, 1]),
  collapseBackdrop: Object.freeze([0.4, 0, 1, 1]),
})
// 毫秒。CSS 侧对应 --ease-out / --dur-fast（public/style.css :root）。
// 声明为数值字典：默认参数取自这里，否则类型推断会把参数收窄成某个具体数字。
/** @type {Readonly<Record<string, number>>} */
export const motionTiming = Object.freeze({
  standard: 220, dialog: 260,
  press: 100, release: 160, selection: 180, content: 160,
  imageOpen: 260, imageClose: 220, imageOut: 100, imageIn: 160,
  effectsOpen: 380, effectsOpenFade: 180, effectsClose: 280, effectsBackdrop: 240,
  backdrop: 180, settings: 220, popover: 180, headerWrite: 240,
  commentOpen: 260, commentClose: 200,
})
const cssEasing = (points) => `cubic-bezier(${points.join(', ')})`

export function prefersReducedMotion() {
  if (!preference && globalThis.window?.matchMedia) {
    preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    preference.addEventListener?.('change', () => {
      if (preference.matches) for (const animation of [...running]) animation.finish()
    })
  }
  return Boolean(preference?.matches)
}

function apply(node, values) {
  for (const [key, value] of Object.entries(values)) {
    const final = Array.isArray(value) ? value.at(-1) : value
    if (key.startsWith('--')) node.style.setProperty(key, final)
    else node.style[key] = final
  }
}

/**
 * @param {HTMLElement} node
 * @param {Record<string, string | number | readonly (string | number)[]> | ((progress: number) => Record<string, string | number>)} values
 * @param {{ duration?: number, easing?: readonly number[], initial?: Record<string, string | number>, immediate?: boolean, onComplete?: () => void, channel?: string }} [options]
 */
export function animateElement(node, values, { duration = motionTiming.standard, easing = motionEasing.out, initial, immediate = false, onComplete, channel = 'default' } = {}) {
  const channels = owners.get(node) || new Map()
  channels.get(channel)?.cancel('interrupted')
  if (initial) apply(node, initial)
  const dynamic = typeof values === 'function'
  const write = (progress) => apply(node, dynamic ? values(progress) : values)
  let controls, settled = false, resolve
  const finished = new Promise((done) => { resolve = done })
  const settle = (status) => {
    if (settled) return
    settled = true
    running.delete(animation)
    if (channels.get(channel) === animation) channels.delete(channel)
    if (!channels.size) owners.delete(node)
    resolve({ status })
    if (status === 'finished') onComplete?.()
  }
  const animation = {
    node, finished,
    cancel(status = 'interrupted') { if (!settled) { controls?.stop(); settle(status) } },
    finish() { if (!settled) { controls?.stop(); write(1); settle('finished') } },
  }
  channels.set(channel, animation)
  owners.set(node, channels)
  running.add(animation)
  if (immediate || prefersReducedMotion() || duration === 0) {
    animation.finish()
  } else {
    if (!globalThis.Motion?.animate || (dynamic && !globalThis.Motion.MotionValue)) {
      animation.cancel('disposed')
      throw new Error('本地 Motion 未加载，请检查静态资源。')
    }
    try {
      if (dynamic) {
        const progress = new globalThis.Motion.MotionValue(0)
        controls = globalThis.Motion.animate(progress, [0, 1], {
          duration: duration / 1000,
          ease: easing,
          onUpdate: (value) => {
            if (!settled) write(value)
          },
        })
      } else {
        controls = globalThis.Motion.animate(node, values, { duration: duration / 1000, ease: easing })
      }
      controls.then(() => {
        if (!settled && dynamic) write(1)
        settle('finished')
      })
    } catch (error) {
      animation.cancel('disposed')
      throw error
    }
  }
  return animation
}

// presence 成对声明视觉:out 为隐藏态,entered 为静止态。
// entered 的 transform 不能写 'none' —— 本地 Motion 把非矩阵字符串当成"各分量 0",
// 插值结果恒为 matrix(0,0,0,0,0,0)(即 scale(0)),节点会被钉成 0 尺寸而消失。
// toast/bubble 的静止态还必须保留自身位移,否则居中定位会被一并抹掉。
const presets = {
  'menu-presence': { out: { opacity: 0, transform: 'translateY(-6px) scale(.98)' }, entered: { opacity: 1, transform: 'translateY(0) scale(1)' } },
  'panel-presence': { out: { opacity: 0, transform: 'translateY(6px) scale(.99)' }, entered: { opacity: 1, transform: 'translateY(0) scale(1)' } },
  'bubble-presence': { out: { opacity: 0, transform: 'translateY(calc(-50% + 5px)) scale(.98)' }, entered: { opacity: 1, transform: 'translateY(-50%) scale(1)' } },
  'toast-presence': { out: { opacity: 0, transform: 'translate(-50%, 8px) scale(.98)' }, entered: { opacity: 1, transform: 'translate(-50%, 0) scale(1)' } },
  'lightbox-presence': { out: { opacity: 0 }, entered: { opacity: 1 } },
  'overlay-presence': { out: { opacity: 0 }, entered: { opacity: 1 } },
  'dialog-presence': { out: { opacity: 0, transform: 'translateY(12px) scale(.98)' }, entered: { opacity: 1, transform: 'translateY(0) scale(1)' } },
  'emoji-panel-presence': { out: { opacity: 0, transform: 'translateY(4px) scale(.98)' }, entered: { opacity: 1, transform: 'translateY(0) scale(1)' } },
  // 只动 transform/opacity；相邻元素的让位由 flipSiblings() 用 transform 完成，不逐帧改宽度。
  'header-write-presence': { out: { opacity: 0, transform: 'translateY(-4px) scale(.98)' }, entered: { opacity: 1, transform: 'translateY(0) scale(1)' } },
}
// 表情面板只动内部托盘,不含透明度。
const emojiTrayPreset = { out: { transform: 'translateY(110%)' }, entered: { transform: 'translateY(0)' } }

export function animatePresence(node, visible, {
  className = 'panel-presence', duration = motionTiming.standard,
  remove = false, hidden = true, immediate = false, onComplete = /** @type {(() => void) | undefined} */ (undefined), easing = motionEasing.out,
} = {}) {
  if (!node) return Promise.resolve({ status: 'disposed' })
  let state = presences.get(node)
  if (state?.visible === visible && !immediate) return state.promise
  if (!state) {
    state = { visible: false, inert: node.inert || false }
    presences.set(node, state)
  }
  const first = !node.classList.contains(className)
  const wasHidden = node.hidden
  state.visible = visible
  const present = `${className}-present`
  const closing = `${className}-closing`
  node.classList.add(className)
  node.classList.toggle(present, visible)
  node.classList.toggle(closing, !visible)
  node.inert = visible ? state.inert : true
  const targetNode = className === 'emoji-panel-presence' && node.classList.contains('emoji-panel-tray')
    ? node.querySelector('.emoji-panel-surface') : node
  const { out, entered } = targetNode !== node
    ? emojiTrayPreset
    : (presets[className] || { out: { opacity: 0 }, entered: { opacity: 1 } })
  const reduced = prefersReducedMotion()
  const initial = visible && (wasHidden || first) ? { ...out } : undefined
  const target = { ...(visible ? entered : out) }
  if (reduced && target.transform) {
    target.transform = entered.transform
    if (initial) initial.transform = entered.transform
  }
  if (visible && hidden) node.hidden = false
  state.animation = animateElement(targetNode, target, {
    initial, duration, immediate, easing,
    onComplete() {
      if (!visible) {
        if (remove) node.remove()
        else if (hidden) node.hidden = true
        node.classList.remove(className, present, closing)
      }
      onComplete?.()
    },
  })
  state.promise = state.animation.finished
  return state.promise
}

export function disposeAnimations(root) {
  if (!root) return
  for (const animation of [...running]) {
    if (animation.node === root || root.contains?.(animation.node)) {
      collapses.delete(animation.node)
      animation.cancel('disposed')
    }
  }
  collapses.delete(root)
  const reset = (node) => {
    const state = presences.get(node)
    if (state) node.inert = state.inert
    presences.delete(node)
  }
  reset(root)
  for (const node of root.querySelectorAll?.('[class*="-presence"]') || []) reset(node)
}

const COLLAPSE_OPEN_TRANSFORM = 'translateY(-8px) scale(0.985)'
const COLLAPSE_CLOSE_TRANSFORM = 'translateY(-6px) scale(0.985)'
const COLLAPSE_REST_TRANSFORM = 'translateY(0px) scale(1)'

function cancelChannels(node, channelNames) {
  const channels = node && owners.get(node)
  if (!channels) return
  for (const name of channelNames) channels.get(name)?.cancel('interrupted')
}

function parseCollapseTransform(raw, fallback) {
  if (!raw || raw === 'none') return fallback
  const match = raw.match(/^matrix\(([^)]+)\)$/)
  if (!match) return raw
  const parts = match[1].split(',').map(Number)
  if (parts.length !== 6 || parts.some(Number.isNaN)) return fallback
  const scale = Math.max(0.5, Math.min(1.5, parts[0]))
  const y = parts[5]
  return `translateY(${y}px) scale(${scale})`
}

function clearCollapseContentStyles(content) {
  if (!content) return
  content.style.opacity = ''
  content.style.transform = ''
  content.style.transformOrigin = ''
  content.style.willChange = ''
}

function clearCollapseStyles(container, content) {
  container.style.height = ''
  container.style.overflow = ''
  container.style.willChange = ''
  clearCollapseContentStyles(content)
}

const collapseCleanups = new WeakMap()

// Motion 的 stop() 会在下一帧把最后采样值再写回内联样式；
// 取消动画后立即落定的样式会被这一帧覆盖，因此下一帧再落定一次。
// 若期间已开始新的折叠动画，则不再干预。
function applyCollapseStyles(container, state, apply, contents = null) {
  apply()
  if (typeof requestAnimationFrame !== 'function') return
  let entry = collapseCleanups.get(container)
  if (!entry) collapseCleanups.set(container, (entry = { token: 0, state: null, apply: null, contents: new Set() }))
  if (contents) for (const node of contents) entry.contents.add(node)
  entry.token += 1
  entry.state = state
  entry.apply = apply
  const token = entry.token
  requestAnimationFrame(() => {
    const current = collapseCleanups.get(container)
    if (!current || current.token !== token) return
    collapseCleanups.delete(container)
    if (current.state ? collapses.get(container) !== current.state : collapses.has(container)) return
    current.apply()
  })
}

export function resetCollapse(container) {
  if (!container) return
  const state = collapses.get(container)
  const content = state?.content || null
  collapses.delete(container)
  cancelChannels(container, ['collapse'])
  if (content) cancelChannels(content, ['collapse-transform', 'collapse-opacity'])
  const contents = new Set(collapseCleanups.get(container)?.contents || [])
  if (content) contents.add(content)
  applyCollapseStyles(
    container,
    null,
    () => {
      clearCollapseStyles(container, null)
      for (const node of contents) clearCollapseContentStyles(node)
    },
    contents,
  )
}

/**
 * 平滑展开/收起高度折叠容器，并在内容节点上同步播放透明度与轻微位移/缩放。
 * 展开完成后释放固定高度与 overflow: hidden，不截断多行自动增高或键盘预留空间；
 * 中途打断时先读实时渲染高度与透明度再取消旧动画，保证反向衔接无跳变。
 *
 * @param {HTMLElement | null} container
 * @param {boolean} expanded
 * @param {{
 *   content?: HTMLElement | null,
 *   openDuration?: number,
 *   closeDuration?: number,
 *   easing?: readonly number[],
 *   immediate?: boolean,
 *   onComplete?: () => void,
 * }} [options]
 */
export function animateCollapse(container, expanded, {
  content = null,
  openDuration = motionTiming.commentOpen,
  closeDuration = motionTiming.commentClose,
  easing = motionEasing.out,
  immediate = false,
  onComplete = /** @type {(() => void) | undefined} */ (undefined),
} = {}) {
  if (!container) return Promise.resolve({ status: 'disposed' })
  const targetContent = content || container
  let state = collapses.get(container)
  if (state?.expanded === expanded && !immediate) return state.promise
  const wasAnimating = Boolean(state?.active)
  const computed = typeof getComputedStyle === 'function' ? getComputedStyle(targetContent) : null
  const liveHeight = container.getBoundingClientRect?.().height ?? 0
  const liveOpacity = wasAnimating && computed ? Number(computed.opacity) : Number.NaN
  const liveTransform = wasAnimating && computed ? computed.transform : ''

  cancelChannels(container, ['collapse'])
  cancelChannels(targetContent, ['collapse-transform', 'collapse-opacity'])
  if (state?.content && state.content !== targetContent) {
    cancelChannels(state.content, ['collapse-transform', 'collapse-opacity'])
  }

  state = { expanded, active: true, content: targetContent, promise: Promise.resolve({ status: 'finished' }) }
  collapses.set(container, state)

  const reduced = immediate || prefersReducedMotion()
  if (reduced) {
    state.active = false
    if (expanded) {
      applyCollapseStyles(container, state, () => clearCollapseStyles(container, targetContent))
    } else {
      applyCollapseStyles(container, state, () => {
        container.style.height = '0px'
        container.style.overflow = 'hidden'
        container.style.willChange = ''
        if (targetContent !== container) {
          targetContent.style.opacity = '0'
          targetContent.style.transform = ''
          targetContent.style.transformOrigin = ''
          targetContent.style.willChange = ''
        }
      })
    }
    onComplete?.()
    return state.promise
  }

  if (expanded) {
    const fromHeight = wasAnimating ? liveHeight : 0
    container.style.height = 'auto'
    container.style.overflow = ''
    const targetHeight = container.getBoundingClientRect?.().height ?? 0
    const fromOpacity = Number.isFinite(liveOpacity) ? liveOpacity : 0
    const fromTransform = wasAnimating
      ? parseCollapseTransform(liveTransform, COLLAPSE_OPEN_TRANSFORM)
      : COLLAPSE_OPEN_TRANSFORM

    if (targetHeight <= 0.5) {
      state.active = false
      applyCollapseStyles(container, state, () => clearCollapseStyles(container, targetContent))
      onComplete?.()
      return state.promise
    }

    container.style.overflow = 'hidden'
    container.style.willChange = 'height'
    container.style.height = `${fromHeight}px`
    if ('scrollTop' in container) container.scrollTop = 0

    targetContent.style.transformOrigin = 'top center'
    targetContent.style.willChange = 'transform, opacity'

    const heightAnim = animateElement(
      container,
      { height: [`${fromHeight}px`, `${targetHeight}px`] },
      { duration: openDuration, easing, channel: 'collapse' },
    )
    const transformAnim = animateElement(
      targetContent,
      { transform: [fromTransform, COLLAPSE_REST_TRANSFORM] },
      { duration: openDuration, easing, channel: 'collapse-transform' },
    )
    const opacityAnim = animateElement(
      targetContent,
      { opacity: [fromOpacity, 1] },
      { duration: Math.round(openDuration * 0.78), easing: motionEasing.fadeInFast, channel: 'collapse-opacity' },
    )
    state.promise = Promise.all([heightAnim.finished, transformAnim.finished, opacityAnim.finished]).then((results) => {
      const finished = results.every((result) => result.status === 'finished')
      if (finished && collapses.get(container) === state && state.expanded) {
        state.active = false
        clearCollapseStyles(container, targetContent)
        onComplete?.()
        return { status: 'finished' }
      }
      return { status: results.find((result) => result.status !== 'finished')?.status || 'interrupted' }
    })
    return state.promise
  }

  const fromHeight = liveHeight
  const fromOpacity = Number.isFinite(liveOpacity) ? liveOpacity : 1
  const fromTransform = wasAnimating
    ? parseCollapseTransform(liveTransform, COLLAPSE_REST_TRANSFORM)
    : COLLAPSE_REST_TRANSFORM

  if (fromHeight <= 0.5) {
    state.active = false
    applyCollapseStyles(container, state, () => {
      container.style.height = '0px'
      container.style.overflow = 'hidden'
      container.style.willChange = ''
      if (targetContent !== container) {
        targetContent.style.opacity = '0'
        targetContent.style.willChange = ''
      }
    })
    onComplete?.()
    return state.promise
  }

  container.style.overflow = 'hidden'
  container.style.willChange = 'height'
  container.style.height = `${fromHeight}px`
  targetContent.style.transformOrigin = 'top center'
  targetContent.style.willChange = 'transform, opacity'

  const heightAnim = animateElement(
    container,
    { height: [`${fromHeight}px`, '0px'] },
    { duration: closeDuration, easing, channel: 'collapse' },
  )
  const transformAnim = animateElement(
    targetContent,
    { transform: [fromTransform, COLLAPSE_CLOSE_TRANSFORM] },
    { duration: closeDuration, easing, channel: 'collapse-transform' },
  )
  const opacityAnim = animateElement(
    targetContent,
    { opacity: [fromOpacity, 0] },
    { duration: Math.round(closeDuration * 0.72), easing: motionEasing.fadeInFast, channel: 'collapse-opacity' },
  )
  state.promise = Promise.all([heightAnim.finished, transformAnim.finished, opacityAnim.finished]).then((results) => {
    const finished = results.every((result) => result.status === 'finished')
    if (finished && collapses.get(container) === state && !state.expanded) {
      state.active = false
      container.style.willChange = ''
      targetContent.style.willChange = ''
      onComplete?.()
      return { status: 'finished' }
    }
    return { status: results.find((result) => result.status !== 'finished')?.status || 'interrupted' }
  })
  return state.promise
}

// 静止态写 translateY(0) 而不是 'none':本地 Motion 会用目标值的函数结构去套源值的
// 数字,'none' 这类非矩阵字符串被当成"各分量 0",插值结果恒为 matrix(0,0,0,0,0,0),
// 节点被永久钉在 scale(0) —— 表现为整块内容消失(登录页白屏),刷新后才恢复。
export function revealElement(node) {
  animateElement(node, { opacity: 1, transform: 'translateY(0)' }, {
    initial: { opacity: 0, transform: prefersReducedMotion() ? 'translateY(0)' : 'translateY(8px)' },
  })
}

// 让一组兄弟节点从变化前的位置滑到变化后的位置（FLIP）：change() 只做一次布局变更，之后每帧只有 transform。
// 用原生 WAAPI（fill: none）而不是 Motion：Motion 结束时会把终值写回内联样式，残留的 translateX(0)
// 也会给 fixed 后代（窄屏铃铛下拉）建立包含块。先读当前渲染位置再取消旧动画，中途再调用会从正在显示的位置接着走。
export const FLIP_ANIMATION_ID = 'flip'
export function cancelFlip(nodes) {
  for (const node of nodes) for (const animation of node.getAnimations?.() || []) if (animation.id === FLIP_ANIMATION_ID) animation.cancel()
}
export function flipSiblings(nodes, change, { duration = motionTiming.standard, easing = motionEasing.out } = {}) {
  const before = nodes.map((node) => node.getBoundingClientRect().left)
  cancelFlip(nodes)
  change()
  if (prefersReducedMotion()) return
  nodes.forEach((node, index) => {
    const offset = before[index] - node.getBoundingClientRect().left
    if (Math.abs(offset) < .5 || typeof node.animate !== 'function') return
    const animation = node.animate({ transform: [`translateX(${offset}px)`, 'translateX(0px)'] }, { duration, easing: cssEasing(easing), fill: 'none' })
    animation.id = FLIP_ANIMATION_ID
  })
}

// 按压缩放用原生 WAAPI 驱动独立的 scale 属性：可交给合成器线程，也不覆盖按钮自身的定位 transform。
// 中途打断时从当前渲染出的缩放值接着走，不跳变。
const PRESSED_SCALE = .97
function pressScaleTo(node, to, duration) {
  const current = node.getAnimations?.().filter((animation) => animation.id === 'press') || []
  const from = getComputedStyle(node).scale
  for (const animation of current) animation.cancel()
  if (typeof node.animate !== 'function') return
  const animation = node.animate({ scale: [from === 'none' ? '1' : from, String(to)] }, {
    duration, easing: cssEasing(motionEasing.out), fill: to === 1 ? 'none' : 'forwards',
  })
  animation.id = 'press'
}
export function installPressMotion(root = document) {
  let pressed = null
  const release = () => {
    if (!pressed) return
    const node = pressed
    pressed = null
    if (node.isConnected) pressScaleTo(node, 1, motionTiming.release)
  }
  root.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary || prefersReducedMotion()) return
    const node = event.target.closest?.('button, a.btn, a.btn-ghost, .mobile-nav a')
    if (!node || node.disabled || node.closest('[inert]')) return
    release()
    pressed = node
    pressScaleTo(node, PRESSED_SCALE, motionTiming.press)
  })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(name, release)
}
