import { animateElement, disposeAnimations, motionEasing, motionTiming } from './motion.js'

// 只有设置首页与其已知子页之间表达层级；直达与站外导航不补播。
export function settingsTransition(from, to) {
  const isSettings = (path) => /^#\/settings(?:\/(?:site|ai|storage|backup|profile))?$/.test(path)
  if (from === to || !isSettings(from) || !isSettings(to)) return 'none'
  if (from === '#/settings') return 'push'
  if (to === '#/settings') return 'pop'
  return 'replace'
}

export function enterSettingsView(node, scope, kind = 'none') {
  if (!scope.alive() || !node.isConnected) return Promise.resolve({ status: 'disposed' })
  const offset = kind === 'push' ? 16 : kind === 'pop' ? -16 : 0
  const animation = animateElement(node, { opacity: 1, transform: 'translateX(0px)' }, {
    initial: { opacity: kind === 'none' ? 1 : 0, transform: `translateX(${offset}px)` },
    duration: kind === 'replace' ? motionTiming.content : motionTiming.settings,
    easing: motionEasing.out,
    immediate: kind === 'none',
  })
  scope.own(() => disposeAnimations(node))
  return animation.finished
}

// 主标签方向判定：纯函数，只比较规范化后的路径（去 hash 前缀与 query）。
// 只有「时间轴 <-> 相册」这一对相邻标签有方向感，其余情况一律不补播位移。
const primaryRoute = (path) => {
  const value = String(path ?? '')
  const bare = value.startsWith('#') ? value.slice(1) : value
  return bare.split('?')[0]
}

export function primaryTabTransition(from, to) {
  const previous = primaryRoute(from),
    next = primaryRoute(to)
  if (previous === '/' && next === '/gallery') return 'forward'
  if (previous === '/gallery' && next === '/') return 'backward'
  return 'none'
}

// 每个节点当前有效的入场动画：迟到的收尾回调不能动到新页/新动画。
const activePrimaryAnimations = new WeakMap()
// 本地 Motion 会在解析完成回调之后再把终值写回内联 style，所以落定要盯一小段时间。
const SETTLE_FRAMES = 4

// 主标签入场：方向感淡入轻位移，复用本地 Motion 与现有动效 token。
// 结束时清除内联 transform：静止态不能留下包含块，否则页内 position: fixed /
// sticky 元素（回到顶部、归档大纲/刻度尺、日期栏、相册月份标题）会错位。
export function enterPrimaryTabView(node, scope, kind = 'none') {
  if (!scope.alive() || !node.isConnected) return Promise.resolve({ status: 'disposed' })
  const offset = kind === 'forward' ? 16 : kind === 'backward' ? -16 : 0
  const settle = () => {
    node.style.opacity = '1'
    node.style.transform = ''
  }
  const animation = animateElement(node, { opacity: 1, transform: 'translateX(0px)' }, {
    initial: { opacity: kind === 'none' ? 1 : 0, transform: `translateX(${offset}px)` },
    duration: motionTiming.standard,
    easing: motionEasing.out,
    immediate: kind === 'none',
    onComplete: settle,
  })
  activePrimaryAnimations.set(node, animation)
  scope.own(() => {
    activePrimaryAnimations.delete(node)
    // 切页打断时直接落定到终态，不留半透明或偏移的残影。
    animation.cancel('disposed')
    settle()
    disposeAnimations(node)
  })
  void animation.finished.then((result) => {
    if (result?.status !== 'finished' || activePrimaryAnimations.get(node) !== animation) return
    settle()
    if (typeof requestAnimationFrame !== 'function') return
    let remaining = SETTLE_FRAMES
    const keepSettled = () => {
      if (activePrimaryAnimations.get(node) !== animation) return
      settle()
      if (--remaining > 0) requestAnimationFrame(keepSettled)
    }
    requestAnimationFrame(keepSettled)
  })
  return animation.finished
}
