// 无框架的界面回归：外观(跟随系统/浅色/深色)恢复与容错、明暗配色对比度、面板手势和弹簧中断。
// 执行：node tests/interface-regression.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { stepSpring, shouldDismiss, attachSheetMotion, projectMomentum, createSpringController, morphMaterial } from '../frontend/src/native/ui/composer-morph.js'
import { animatePresence, animateElement, disposeAnimations, motionTiming, motionEasing, flipSiblings, installPressMotion } from '../frontend/src/native/ui/motion.js'
import { enterSettingsView, settingsTransition } from '../frontend/src/native/ui/settings-motion.js'
import { createViewScope } from '../frontend/src/native/views/scope.js'

const source = readFileSync(new URL('../public/js/theme.js', import.meta.url), 'utf8')
// system 档由系统偏好决定,这里用可控的 matchMedia 模拟深色系统
function themeEnvironment(stored, blocked = false, systemDark = false) {
  const events = new EventTarget()
  events.matchMedia = (query) => ({
    get matches() { return systemDark && query.includes('prefers-color-scheme: dark') },
    addEventListener() {},
  })
  const root = { dataset: {} }
  const meta = { content: '' }
  const storage = new Map([['journal-theme', stored]])
  const context = {
    window: events, Event, EventTarget,
    document: { documentElement: root, querySelector: () => ({ setAttribute: (_key, value) => { meta.content = value } }) },
    localStorage: {
      getItem: (key) => { if (blocked) throw Error('存储不可用'); return storage.get(key) },
      setItem: (key, value) => { if (blocked) throw Error('存储不可用'); storage.set(key, value) },
    },
  }
  vm.runInNewContext(source, context)
  return { theme: events.JournalTheme, storage, root, meta, events }
}
// 旧版存的是 pink/blue/cream,配色收敛后一律回落成「跟随系统」
for (const stored of [undefined, '', 'unknown', '<script>', 'pink', 'blue', 'cream']) {
  const environment = themeEnvironment(stored)
  assert.equal(environment.theme.preference, 'system', String(stored))
  assert.equal(environment.theme.current, 'light', String(stored))
}
const systemDark = themeEnvironment(undefined, false, true)
assert.equal(systemDark.theme.current, 'dark', '跟随系统时要解析成深色')
assert.equal(systemDark.meta.content, '#000000', '浏览器界面色要跟着深浅切换')
for (const [id, expected] of [['light', 'light'], ['dark', 'dark'], ['system', 'light']]) {
  const environment = themeEnvironment('light')
  assert.equal(environment.theme.set(id), true)
  assert.equal(environment.theme.preference, id)
  assert.equal(environment.theme.current, expected)
  assert.equal(environment.storage.get('journal-theme'), id)
}
const blocked = themeEnvironment('light', true)
assert.equal(blocked.theme.preference, 'system', '读不到本机存储时回落为跟随系统')
assert.equal(blocked.theme.set('dark'), false, '存储不可用时要如实返回 false')
assert.equal(blocked.theme.current, 'dark', '存不下也要立刻生效')
const synced = themeEnvironment('light')
synced.events.dispatchEvent(Object.assign(new Event('storage'), { key: 'journal-theme', newValue: 'dark' }))
assert.equal(synced.theme.current, 'dark')
synced.events.dispatchEvent(Object.assign(new Event('storage'), { key: null, newValue: null }))
assert.equal(synced.theme.current, 'light')

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')
assert.equal(motionTiming.standard, 220)
assert.match(css, /\.menu-presence-closing/)
assert.doesNotMatch(css, /@keyframes page-in/)
assert.doesNotMatch(css, /@keyframes pop/)
// 容器变形由 ui/composer-morph.js 管理，样式必须和它对得上。
assert.match(css, /\.composer-morph\s*\{/)
assert.match(css, /\.composer-overlay\.morph\s*>\s*\.composer-dialog/)
assert.match(css, /\.composer-origin-hidden\s*\{/)
// 大投影不跟变形层改尺寸重绘:变形层伪元素不带投影,投影单独钉在静止几何上只改 opacity
assert.doesNotMatch(css, /\.composer-morph::before \{[^}]*box-shadow/)
assert.match(css, /\.composer-morph::after \{[^}]*box-shadow: var\(--glass-rim\);/)
assert.match(css, /\.composer-morph-shadow \{[^}]*box-shadow: var\(--shadow-pop\);[^}]*will-change: opacity;/)
assert.doesNotMatch(css, /--press-scale/)
assert.match(css, /\.comment-reply-state\[hidden\] \{ display: none; \}/)
assert.match(css, /\.comment-form\[hidden\] \{ display: none; \}/)
assert.match(css, /\.comment-form\.keyboard-open \{ margin-bottom: var\(--comment-keyboard-space/)
assert.match(css, /\.emoji-panel-tray/)
assert.match(css, /@media \(hover: none\), \(pointer: coarse\)/)
assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)/)
assert.match(css, /@keyframes day-progress-flow/)
assert.match(css, /@keyframes day-progress-particles/)
assert.match(css, /\.day-progress-fill \{[\s\S]*?transform: scaleX\(var\(--day-progress\)\)/)
assert.match(css, /\.comment-reply-state \{[^}]*flex: 0 0 100%/)
assert.match(css, /\.comment-reply-cancel \{[^}]*margin-left: auto/)
function tokens(block) {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[a-f0-9]{6})/g)].map((match) => [match[1], match[2]]))
}
function luminance(hex) {
  return hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
    .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0)
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((a, b) => b - a)
  return (values[0] + .05) / (values[1] + .05)
}
const light = tokens(css.match(/:root \{([^}]+)\}/)[1])
const dark = { ...light, ...tokens(css.match(/\[data-theme="dark"\] \{([^}]+)\}/)[1]) }
for (const [scheme, colors, onAccent] of [['light', light, '#ffffff'], ['dark', dark, '#2a0d18']]) {
  for (const foreground of ['--ink', '--text', '--muted', '--faint', '--danger', '--success', '--warning']) {
    for (const background of ['--bg', '--surface']) {
      assert.ok(contrast(colors[foreground], colors[background]) >= 4.5, `${scheme} ${foreground}/${background}`)
    }
  }
  // 强调色在浅色底上既要能当按钮底(白字),也要能当文字色
  assert.ok(contrast(onAccent, colors['--accent']) >= 4.5, `${scheme} 按钮文字`)
  assert.ok(contrast(colors['--accent-deep'], colors['--bg']) >= 4.5, `${scheme} 强调文字/底`)
}

let spring = { position: 300, velocity: 0 }
for (let i = 0; i < 120; i++) spring = stepSpring(spring.position, spring.velocity, 0, 1 / 60)
assert.ok(Math.abs(spring.position) < .001)
assert.ok(Math.abs(spring.velocity) < .001)
const interrupted = stepSpring(100, 400, 0, .001)
assert.ok(interrupted.position > 100, '反向目标先继承原速度，不能瞬间反跳')
assert.equal(shouldDismiss(40, 1400, 500), true, '短距离快速下甩可以收起')
assert.equal(shouldDismiss(140, -300, 500), false, '向上反拉取消收起')
assert.equal(shouldDismiss(40, 0, 500), false, '短距离慢拖回位')
assert.ok(Math.abs(projectMomentum(1000, .99) - 99) < .001)
assert.equal(projectMomentum(0), 0)

const original = { window: globalThis.window, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, performance: globalThis.performance, Motion: globalThis.Motion }
let time = 0
let nextFrame = 0
let reduced = false
const frames = new Map()
const fakeWindow = new EventTarget()
// narrow = 窄屏(移动端);容器变形在移动端与桌面端都要生效,所以两档各测一遍
let narrow = true
const reducedMedia = new EventTarget()
Object.defineProperty(reducedMedia, 'matches', { get: () => reduced })
fakeWindow.matchMedia = (query) => query.includes('reduced-motion') ? reducedMedia : ({ get matches() { return query.includes('max-width') ? narrow : true } })
globalThis.window = fakeWindow
globalThis.performance = { now: () => time }
globalThis.requestAnimationFrame = (callback) => { const id = ++nextFrame; frames.set(id, callback); return id }
globalThis.cancelAnimationFrame = (id) => frames.delete(id)
// 可控的库边界：只模拟 Motion 完成/停止信号，业务层必须正确处理所有结果。
const motionCalls = []
globalThis.Motion = { animate(node, values, options) {
  motionCalls.push({ node, values, options })
  const { duration } = options
  let resolve, frame
  const finished = new Promise((done) => { resolve = done })
  const started = time
  const tick = () => {
    if (time - started < duration * 1000) { frame = requestAnimationFrame(tick); return }
    for (const [key, value] of Object.entries(values)) node.style[key] = Array.isArray(value) ? value.at(-1) : value
    resolve()
  }
  frame = requestAnimationFrame(tick)
  return { then: (callback) => finished.then(callback), stop: () => cancelAnimationFrame(frame) }
} }
function advance(count = 90) {
  for (let i = 0; i < count; i++) {
    time += 1000 / 60
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach((callback) => callback(time))
  }
}
function panel() {
  const handle = new EventTarget()
  handle.setPointerCapture = () => {}
  handle.releasePointerCapture = () => {}
  const dialog = Object.assign(presenceNode(), { offsetHeight: 500 })
  const overlay = { style: {} }
  let closed = false
  const motion = attachSheetMotion(dialog, overlay, handle, () => { closed = true; motion.dispose() })
  const send = (type, y) => {
    const event = Object.assign(new Event(type), { clientY: y, pointerId: 1, isPrimary: true, button: 0 })
    Object.defineProperty(event, 'timeStamp', { value: time })
    return handle.dispatchEvent(event)
  }
  return { motion, dialog, send, get closed() { return closed } }
}
// 容器变形需要更完整的替身:遮罩层、触发元素、变形层都要能量几何并记录样式
function morphPanel() {
  const previousDocument = globalThis.document
  const previousComputedStyle = globalThis.getComputedStyle
  const handle = new EventTarget()
  handle.setPointerCapture = () => {}
  handle.releasePointerCapture = () => {}
  const dialogRect = { left: 20, top: 199, width: 350, height: 446 }
  // 面板直接子节点:内容透明度与位移直接写在它们身上,不经过可继承 CSS 变量。
  const content = { style: {} }
  const dialog = { offsetHeight: 446, style: {}, children: [content], getBoundingClientRect: () => dialogRect }
  const overlayStyles = new Map()
  const overlayClasses = new Set()
  const appended = []
  const overlay = {
    style: { setProperty: (key, value) => overlayStyles.set(key, value) },
    classList: {
      toggle: (name, on) => { if (on) overlayClasses.add(name); else overlayClasses.delete(name) },
      remove: (name) => overlayClasses.delete(name),
      contains: (name) => overlayClasses.has(name),
    },
    appendChild: (node) => appended.push(node),
    insertBefore: (node, before) => appended.splice(appended.indexOf(before), 0, node),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
  }
  const morphStyles = new Map()
  const morph = {
    className: '',
    style: { setProperty: (key, value) => morphStyles.set(key, value) },
    setAttribute: () => {},
    remove: () => {},
  }
  const scrim = { className: '', style: {}, setAttribute: () => {}, remove: () => {} }
  const shadow = { className: '', style: {}, setAttribute: () => {}, remove: () => {} }
  const originRect = { left: 180, top: 772, width: 96, height: 50 }
  const originClasses = new Set()
  const origin = {
    isConnected: true,
    getBoundingClientRect: () => originRect,
    classList: {
      toggle: (name, on) => { if (on) originClasses.add(name); else originClasses.delete(name) },
      remove: (name) => originClasses.delete(name),
      contains: (name) => originClasses.has(name),
    },
  }
  const created = [morph, scrim, shadow]
  globalThis.document = { createElement: () => created.shift() }
  globalThis.getComputedStyle = (node) => node === origin
    ? { backgroundColor: 'rgb(184, 73, 107)' }
    : { borderTopLeftRadius: '22px', borderTopRightRadius: '22px', borderBottomRightRadius: '0px', borderBottomLeftRadius: '0px' }
  let closed = false
  const motion = attachSheetMotion(dialog, overlay, handle, () => { closed = true; motion.dispose() }, { origin })
  return {
    motion, dialog, rect: dialogRect, morph, scrim, shadow, content, morphStyles, overlayStyles, overlayClasses, appended,
    // 变形层位置写在 transform 上(合成器位移),这里还原成相对遮罩层的 left/top。
    left: () => /translate3d\(([^,]+),/.exec(morph.style.transform || '')?.[1],
    top: () => /translate3d\([^,]+, ([^,]+),/.exec(morph.style.transform || '')?.[1],
    send(type, y) {
      const event = Object.assign(new Event(type), { clientY: y, pointerId: 1, isPrimary: true, button: 0 })
      Object.defineProperty(event, 'timeStamp', { value: time })
      handle.dispatchEvent(event)
    },
    fillAlpha: () => {
      const match = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(morph.style.background || '')
      return match && match[4] !== undefined ? Number(match[4]) : 1
    },
    get closed() { return closed },
    pillHidden: () => originClasses.has('composer-origin-hidden'),
    shadowOpacity: () => Number(shadow.style.opacity || 0),
    restore() {
      globalThis.document = previousDocument
      globalThis.getComputedStyle = previousComputedStyle
    },
  }
}

function presenceNode() {
  const names = new Set()
  return {
    hidden: true,
    isConnected: true,
    removed: false,
    style: { setProperty(key, value) { this[key] = value } },
    classList: {
      add: (...values) => values.forEach((value) => names.add(value)),
      remove: (...values) => values.forEach((value) => names.delete(value)),
      contains: (value) => names.has(value),
      toggle: (value, on) => on ? names.add(value) : names.delete(value),
    },
    remove() { this.removed = true; this.isConnected = false },
    hasClass(value) { return names.has(value) },
  }
}
try {
  const controllerUpdates = []
  const controllerRests = []
  const controller = createSpringController({
    value: 0,
    response: .34,
    reducedMotion: () => reduced,
    onUpdate: (position, velocity, target) => controllerUpdates.push({ position, velocity, target }),
    onRest: (target) => controllerRests.push(target),
  })
  controller.retarget(120)
  advance(8)
  const interruptedPosition = controller.getValue()
  controller.retarget(-36)
  assert.ok(controller.getValue() >= interruptedPosition - .001, '重定向从当前 presentation value 继续')
  advance(120)
  assert.ok(Math.abs(controller.getValue() + 36) < .001, '重定向最终到达新目标')
  assert.ok(controllerRests.includes(-36), '重定向完成回调只在目标稳定后触发')
  assert.ok(controllerUpdates.some((update) => update.target === 120), '控制器持续报告目标与速度')
  // 首帧画起点:挂载同帧的表单渲染/懒加载会拖慢第一次 rAF,从调用时刻计时会让第一眼就跳过一段动画。
  const firstFrame = createSpringController({ value: 0, response: .3 })
  firstFrame.retarget(100)
  advance(1)
  assert.equal(firstFrame.getValue(), 0, '弹簧首帧渲染起点而不是吞掉起始段')
  firstFrame.dispose()
  // 软调整:布局重排时换目标/挪位置,不能打断正在跑的帧,也不能丢速度
  const soft = createSpringController({ value: 0, response: .3 })
  soft.retarget(120)
  advance(6)
  const softBefore = { value: soft.getValue(), velocity: soft.getVelocity() }
  assert.equal(soft.isAnimating(), true)
  soft.adjust(80, 0)
  assert.equal(soft.getValue(), 80, '软调整把位置挪到新进度')
  assert.equal(soft.getTarget(), 0, '软调整换掉目标')
  assert.ok(Math.abs(soft.getVelocity() - softBefore.velocity) < 1e-9, '软调整保留当前速度')
  assert.equal(soft.isAnimating(), true, '软调整不打断正在跑的帧')
  advance(90)
  assert.ok(Math.abs(soft.getValue()) < .5, '软调整后照常收敛')
  soft.dispose()

  const paced = createSpringController({ value: 0, response: .6 })
  paced.retarget(100)
  advance(12)
  const slowValue = paced.getValue()
  paced.setResponse(.25)
  paced.set(0, 0)
  paced.retarget(100)
  advance(12)
  assert.ok(paced.getValue() > slowValue + 10, 'setResponse 之后按新节奏收敛')
  paced.dispose()
  controller.dispose()

  for (const child of ['site', 'ai', 'storage', 'backup', 'profile']) {
    assert.equal(settingsTransition('#/settings', `#/settings/${child}`), 'push')
    assert.equal(settingsTransition(`#/settings/${child}`, '#/settings'), 'pop')
    assert.equal(settingsTransition('', `#/settings/${child}`), 'none', '直达不补播层级动画')
  }
  assert.equal(settingsTransition('#/settings/ai', '#/settings/storage'), 'replace')
  assert.equal(settingsTransition('#/gallery', '#/settings'), 'none')
  assert.equal(settingsTransition('#/settings', '#/settings'), 'none')
  const easingNode = presenceNode()
  const customEasing = animateElement(easingNode, { opacity: 1 }, { duration: 180, easing: motionEasing.move })
  assert.equal(motionCalls.at(-1).options.duration, .18, '毫秒仅在库边界换算成秒')
  assert.equal(motionCalls.at(-1).options.ease, motionEasing.move, '调用方缓动透传到 Motion')
  customEasing.cancel()
  assert.deepEqual(await customEasing.finished, { status: 'interrupted' })
  const settingsScope = createViewScope()
  const settingsNode = Object.assign(presenceNode(), { dataset: {}, isConnected: true })
  const pushedSettings = enterSettingsView(settingsNode, settingsScope, 'push')
  assert.equal(settingsNode.style.transform, 'translateX(16px)')
  assert.equal(motionCalls.at(-1).options.duration, .22)
  assert.equal(motionCalls.at(-1).options.ease, motionEasing.out)
  settingsScope.dispose()
  assert.deepEqual(await pushedSettings, { status: 'disposed' }, '切页立即结束设置入场')
  const poppedScope = createViewScope()
  const poppedSettings = enterSettingsView(settingsNode, poppedScope, 'pop')
  assert.equal(settingsNode.style.transform, 'translateX(-16px)')
  advance(30)
  assert.deepEqual(await poppedSettings, { status: 'finished' })
  assert.equal(settingsNode.style.transform, 'translateX(0px)', '终值保持单位变换')
  poppedScope.dispose()
  const deadScope = createViewScope()
  deadScope.dispose()
  assert.deepEqual(await enterSettingsView(settingsNode, deadScope), { status: 'disposed' })
  assert.equal(motionTiming.press, 100)
  assert.equal(motionTiming.release, 160)
  const presence = presenceNode()
  animatePresence(presence, true, { className: 'test-presence', duration: 20 })
  advance(1)
  assert.equal(presence.hidden, false)
  assert.equal(presence.hasClass('test-presence-present'), true)
  const closePresence = animatePresence(presence, false, { className: 'test-presence', duration: 1, remove: true })
  assert.equal(presence.removed, false, '退出动画完成前保留节点')
  advance(3)
  await closePresence
  assert.equal(presence.removed, true, '退出动画完成后移除节点')

  const interruptedPresence = presenceNode()
  animatePresence(interruptedPresence, true, { className: 'test-presence', duration: 20 })
  advance(1)
  const interruptedExit = animatePresence(interruptedPresence, false, { className: 'test-presence', duration: 50, remove: true })
  animatePresence(interruptedPresence, true, { className: 'test-presence', duration: 20 })
  advance(1)
  assert.equal(interruptedPresence.removed, false, '重新打开会取消上一段退出')
  assert.equal(interruptedPresence.hasClass('test-presence-present'), true)
  assert.deepEqual(await interruptedExit, { status: 'interrupted' }, '退出被重开打断后 Promise 仍必须结束')
  const disposedExit = animatePresence(interruptedPresence, false, { duration: 50, remove: true })
  disposeAnimations(interruptedPresence)
  assert.deepEqual(await disposedExit, { status: 'disposed' }, '销毁也结束等待')
  const reopened = animatePresence(interruptedPresence, true)
  advance(30)
  assert.deepEqual(await reopened, { status: 'finished' }, '销毁后重新打开建立新的生命周期')
  const concurrent = presenceNode()
  const appearance = animateElement(concurrent, { opacity: 1 })
  const press = animateElement(concurrent, { '--press-scale': .97 }, { channel: 'press' })
  advance(30)
  assert.deepEqual(await appearance.finished, { status: 'finished' }, '按压不取消同节点的入场')
  assert.deepEqual(await press.finished, { status: 'finished' })
  // FLIP:邻居从变化前的位置滑回(原生 WAAPI,fill: none,结束后不留内联样式);中途再变化先取消旧动画
  const flipNode = (lefts) => {
    let index = 0
    const calls = []
    const node = {
      style: {},
      calls,
      getBoundingClientRect: () => ({ left: lefts[Math.min(index, lefts.length - 1)] }),
      getAnimations: () => calls.filter((call) => !call.cancelled).map((call) => call.animation),
      animate(keyframes, options) {
        const call = { keyframes, options, cancelled: false }
        call.animation = { id: '', cancel: () => { call.cancelled = true } }
        calls.push(call)
        return call.animation
      },
    }
    node.next = () => { index++ }
    return node
  }
  const neighbour = flipNode([100, 10, 10, 40])
  flipSiblings([neighbour], () => neighbour.next(), { duration: 50 })
  assert.deepEqual(neighbour.calls[0].keyframes, { transform: ['translateX(90px)', 'translateX(0px)'] }, '从变化前的位置起步')
  assert.equal(neighbour.calls[0].options.fill, 'none', '结束后不保留 transform,不给 fixed 后代留包含块')
  assert.equal(neighbour.calls[0].animation.id, 'flip')
  flipSiblings([neighbour], () => neighbour.next(), { duration: 50 })
  assert.equal(neighbour.calls[0].cancelled, true, '再次变化先取消正在进行的滑动')
  const still = flipNode([40, 40])
  flipSiblings([still], () => still.next(), { duration: 50 })
  assert.equal(still.calls.length, 0, '位置不变时不起动画')
  reduced = true
  const instant = flipNode([100, 10])
  flipSiblings([instant], () => instant.next(), { duration: 50 })
  assert.equal(instant.calls.length, 0, '减少动态时直接到位')
  reduced = false

  // 按压:原生 WAAPI 驱动独立 scale;打断时从当前渲染值接着走,松开不保留 fill
  const pressRoot = new EventTarget()
  const pressCalls = []
  let renderedScale = 'none'
  const pressed = {
    disabled: false,
    isConnected: true,
    closest: (selector) => (selector === '[inert]' ? null : pressed),
    getAnimations: () => pressCalls.filter((call) => !call.cancelled).map((call) => call.animation),
    animate(keyframes, options) {
      const call = { keyframes, options, cancelled: false }
      call.animation = { id: '', cancel: () => { call.cancelled = true } }
      pressCalls.push(call)
      return call.animation
    },
  }
  const previousComputed = globalThis.getComputedStyle
  globalThis.getComputedStyle = () => ({ scale: renderedScale })
  try {
    installPressMotion(pressRoot)
    const down = Object.assign(new Event('pointerdown'), { button: 0, isPrimary: true })
    Object.defineProperty(down, 'target', { value: { closest: () => pressed } })
    pressRoot.dispatchEvent(down)
    assert.deepEqual(pressCalls[0].keyframes, { scale: ['1', '0.97'] }, '首次按压从 1 起步')
    assert.equal(pressCalls[0].options.duration, motionTiming.press)
    assert.equal(pressCalls[0].options.fill, 'forwards', '按住期间保持缩小')
    renderedScale = '0.985'
    pressRoot.dispatchEvent(new Event('pointerup'))
    assert.equal(pressCalls[0].cancelled, true, '松开先结束按下动画')
    assert.deepEqual(pressCalls[1].keyframes, { scale: ['0.985', '1'] }, '松开从当前渲染值接着走,不跳变')
    assert.equal(pressCalls[1].options.fill, 'none', '回弹结束不残留 scale')
  } finally { globalThis.getComputedStyle = previousComputed }

  assert.deepEqual(morphMaterial(1), { glassOpacity: 0, paper: 0, content: 0, fillAlpha: 1 }, '起点是触发元素实色')
  assert.deepEqual(morphMaterial(0), { glassOpacity: 0, paper: 1, content: 1, fillAlpha: 0 }, '终点是实心纸面与完整内容')
  assert.ok(morphMaterial(.5).glassOpacity > .9 && morphMaterial(.5).paper === 0, '中段是液态玻璃')

  const runtime = animateElement(presenceNode(), { opacity: 1 })
  reduced = true
  reducedMedia.dispatchEvent(new Event('change'))
  assert.deepEqual(await runtime.finished, { status: 'finished' }, '运行时改成减少动态立即落定')

  reduced = true
  const reducedPresence = presenceNode()
  animatePresence(reducedPresence, true, { className: 'test-presence' })
  assert.equal(reducedPresence.hasClass('test-presence-present'), true)
  animatePresence(reducedPresence, false, { className: 'test-presence', remove: true })
  assert.equal(reducedPresence.removed, true, '减少动态立即完成 presence 清理')
  reduced = false

  const first = morphPanel()
  try {
    advance()
    first.send('pointerdown', 200)
    time += 50
    first.send('pointermove', 420)
    first.send('pointercancel', 420)
    advance()
    assert.equal(first.closed, false, '系统取消手势不能关闭写作面板')
    assert.equal(first.morph.style.display, 'none', '取消后表面回到展开态')
    first.motion.close()
    advance(3)
    const position = first.top()
    first.send('pointerdown', 400)
    assert.equal(first.top(), position, '抓住关闭中的面板时不跳动')
    time += 30
    first.send('pointermove', 250)
    first.send('pointerup', 250)
    advance()
    assert.equal(first.closed, false, '关闭途中可反拉打开')
    first.motion.close()
    advance()
    assert.equal(first.closed, true)
  } finally { first.restore() }

  // 松手必须从拖到的位置接着走:弹簧内部位置要与手势同步,否则画面先跳回按下时的位置
  const dragged = morphPanel()
  try {
    advance(90)
    dragged.send('pointerdown', 200)
    time += 200
    dragged.send('pointermove', 240)
    const heldTop = parseFloat(dragged.top())
    time += 200
    dragged.send('pointermove', 240)
    dragged.send('pointerup', 240)
    advance(1)
    assert.equal(dragged.morph.style.display, '', '松手后第一帧变形层仍可见')
    assert.ok(Math.abs(parseFloat(dragged.top()) - heldTop) < 30, `松手不跳变:${heldTop} -> ${dragged.top()}`)
  } finally { dragged.restore() }

  // 容器变形:移动端面板从触发元素长出来,关闭时收回同一处
  const morphing = morphPanel()
  try {
    assert.deepEqual(morphing.appended, [morphing.shadow, morphing.morph, morphing.scrim], '投影层垫在变形层下面,遮罩独立成层')
    assert.equal(morphing.shadow.style.transform, 'translate3d(20px, 199px, 0)', '投影钉在面板静止位置')
    assert.equal(morphing.shadow.style.width, '350px')
    assert.equal(morphing.shadow.style.height, '446px')
    assert.equal(morphing.shadow.style.borderRadius, '22px 22px 0px 0px', '投影圆角跟面板静止圆角一致')
    assert.equal(morphing.overlayClasses.has('has-scrim'), true, '遮罩本体让出底色')
    assert.equal(morphing.overlayClasses.has('morph'), true, '起点由变形层接管表面')
    assert.equal(morphing.left(), '180px')
    assert.equal(morphing.top(), '772px')
    assert.equal(morphing.morph.style.width, '96px')
    assert.equal(morphing.morph.style.height, '50px')
    assert.equal(morphing.morph.style.borderRadius, '25px 25px 25px 25px', '起点四角收成胶囊')
    assert.equal(morphing.content.style.opacity, '0', '起点不显示面板内容')
    assert.equal(morphing.scrim.style.opacity, '0', '起点遮罩完全透明')
    assert.equal(morphing.overlayStyles.size, 0, '不在遮罩上逐帧写可继承 CSS 变量')
    assert.equal(morphing.pillHidden(), true, '变形期间触发元素由变形层顶替')
    assert.equal(morphing.morphStyles.get('--morph-glass-opacity'), '0', '起点还是触发元素的实色,不是玻璃')
    assert.equal(morphing.fillAlpha(), 1)
    advance(4)
    assert.equal(morphing.morph.style.display, '', '展开过程中变形层可见')
    assert.ok(parseFloat(morphing.morph.style.width) > 96, '展开过程中尺寸向面板靠拢')
    assert.ok(parseFloat(morphing.top()) < 772, '展开过程中向面板位置移动')
    assert.equal(morphing.pillHidden(), true, '展开过程中触发元素仍然被顶替')
    assert.ok(Number(morphing.morphStyles.get('--morph-glass-opacity')) > 0, '滑行期间是液态玻璃')
    assert.equal(morphing.morphStyles.get('--morph-paper'), '0', '滑行期间还没凝成纸面')
    assert.equal(morphing.shadowOpacity(), 0, '滑行途中不显示大投影')
    const shadowGeometry = morphing.shadow.style.transform + morphing.shadow.style.width + morphing.shadow.style.height
    assert.ok(morphing.fillAlpha() < 1, '玻璃阶段触发元素的实色要让位')
    let landed = false
    for (let i = 0; i < 90 && !landed; i++) { advance(1); landed = morphing.shadowOpacity() > 0 && morphing.morph.style.display === '' }
    assert.ok(landed, '纸面凝出的最后一段投影淡入')
    assert.equal(morphing.shadowOpacity(), Number(morphing.morphStyles.get('--morph-paper')), '投影与纸面同步凝出')
    assert.equal(morphing.shadow.style.transform + morphing.shadow.style.width + morphing.shadow.style.height, shadowGeometry, '投影几何逐帧不变')
    advance(90)
    assert.equal(morphing.pillHidden(), false, '落地后交还触发元素')
    assert.equal(morphing.overlayClasses.has('morph'), false, '静止后表面还给面板本体')
    assert.equal(morphing.morph.style.display, 'none', '静止后变形层收起来')
    assert.equal(morphing.content.style.opacity, '', '静止后清除内容的内联透明度')
    assert.equal(morphing.content.style.translate, '', '静止后清除内容的内联位移')
    assert.equal(morphing.scrim.style.opacity, '1', '静止后遮罩完全显示')
    assert.equal(morphing.morphStyles.get('--morph-paper'), '1', '最后一段才凝成纸面')
    assert.equal(morphing.shadow.style.display, 'none', '交还面板后投影层随变形层收起')
    assert.equal(morphing.morphStyles.get('--morph-glass-opacity'), '0', '纸面凝出后玻璃退场')
    morphing.motion.close()
    advance(4)
    assert.equal(morphing.overlayClasses.has('morph'), true, '关闭时重新接管表面')
    assert.ok(parseFloat(morphing.top()) > 300, '关闭途中向触发元素收回')
    assert.ok(Number(morphing.morphStyles.get('--morph-glass-opacity')) > 0, '缩回去同样是液态玻璃')
    assert.equal(morphing.pillHidden(), true)
    advance(90)
    assert.equal(morphing.closed, true, '收回原位后收尾')
    assert.equal(morphing.left(), '180px')
    assert.equal(morphing.top(), '772px', '最终落到触发元素原位')
    assert.equal(morphing.morph.style.borderRadius, '25px 25px 25px 25px')
    assert.equal(morphing.morphStyles.get('--morph-glass-opacity'), '0', '回到实色胶囊')
    assert.equal(morphing.fillAlpha(), 1)
  } finally {
    morphing.restore()
  }

  // 桌面端走同一条变形路径(不是只有窄屏才播)
  narrow = false
  const widePanel = morphPanel()
  try {
    assert.equal(widePanel.overlayClasses.has('morph'), true, '桌面端同样从触发元素长出来')
    assert.equal(widePanel.left(), '180px')
    assert.equal(widePanel.morph.style.width, '96px')
    widePanel.motion.close()
    advance(90)
    assert.equal(widePanel.closed, true, '桌面端也能收回触发元素')
    assert.equal(widePanel.top(), '772px')
  } finally {
    widePanel.restore()
  }
  narrow = true

  // 输入法一起一落会改面板几何:重新量完继续动画,不能跳到终点、也不能直接收尾
  const resized = morphPanel()
  try {
    advance(3)
    const midWidth = parseFloat(resized.morph.style.width)
    fakeWindow.dispatchEvent(new Event('resize'))
    assert.equal(resized.morph.style.display, '', '重排后变形层还在')
    assert.ok(parseFloat(resized.morph.style.width) >= midWidth, '重排把入场动画接着往下走')
    assert.ok(parseFloat(resized.morph.style.width) < 350, '重排没有把入场动画直接跳到终点')
    advance(60)
    assert.equal(resized.morph.style.display, 'none', '重排后照常落地')
    resized.motion.close()
    advance(3)
    fakeWindow.dispatchEvent(new Event('resize'))
    assert.equal(resized.closed, false, '收起途中重排不能直接收尾')
    assert.equal(resized.morph.style.display, '', '收起途中重排仍看得见变形层')
    advance(90)
    assert.equal(resized.closed, true, '重排后照常收回触发元素')
    assert.equal(resized.top(), '772px')
  } finally {
    resized.restore()
  }

  // 表单在挂载后撑高面板:进度量程随之换新,但入场进度不能倒退,终点按新几何落定
  const grown = morphPanel()
  try {
    advance(1)
    const startTop = parseFloat(grown.top())
    grown.dialog.offsetHeight = 740
    grown.rect.height = 740
    fakeWindow.dispatchEvent(new Event('resize'))
    advance(2)
    assert.ok(parseFloat(grown.top()) <= startTop + .001, '面板变高时入场进度不倒退')
    advance(88)
    assert.equal(grown.morph.style.display, 'none', '按新几何照常落地')
    assert.ok(Math.abs(parseFloat(grown.morph.style.height) - 740) < 2, '终点矩形就是撑开后的面板')
  } finally {
    grown.restore()
  }

  reduced = true
  const stillMorph = morphPanel()
  try {
    assert.equal(stillMorph.overlayClasses.has('morph'), false, '减少动态时不播变形')
    assert.equal(stillMorph.morph.style.display, 'none', '减少动态时变形层保持收起')
    stillMorph.motion.close()
    assert.equal(stillMorph.closed, true, '减少动态立即收回')
  } finally {
    stillMorph.restore()
  }
  const second = panel()
  advance(1)
  // 静止态写显式变换而非 'none':本地 Motion 会把 'none' 插值成 scale(0)(登录页白屏的根因)。
  assert.equal(second.dialog.style.transform, 'translateY(0) scale(1)')
  assert.equal(second.dialog.style.opacity, 1)
  second.motion.close()
  advance(1)
  assert.equal(second.closed, true, '减少动态立即结束位移')
  assert.equal(frames.size, 0, '关闭后清理动画帧')
  const oldScope = createViewScope()
  let release, writes = 0, cleaned = 0
  const response = new Promise((done) => { release = done })
  const delayed = response.then(() => { if (oldScope.alive()) writes++ })
  oldScope.own(() => cleaned++)
  oldScope.timeout(() => writes++, 0)
  oldScope.dispose()
  release()
  await delayed
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(oldScope.signal.aborted, true)
  assert.equal(cleaned, 1)
  assert.equal(writes, 0, '旧视图响应和计时器都不能提交')
} finally {
  Object.assign(globalThis, original)
}
console.log('通过：外观三档恢复、旧值回落、跨页同步、明暗对比度、弹簧连续性(含换挡)、取消手势、反向中断、容器变形、键盘重排与减少动态。')
