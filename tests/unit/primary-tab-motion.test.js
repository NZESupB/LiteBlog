import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let primaryTabTransition, enterPrimaryTabView, settingsTransition, createViewScope
let motionEasing, motionTiming, animate, preference, controls, scopes

beforeEach(async () => {
  vi.resetModules()
  scopes = []
  controls = []
  preference = new EventTarget()
  preference.matches = false
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => preference),
  )
  // 只替代本地 Motion 的时钟，保留真实动效入口、所有权、scope 与偏好监听。
  animate = vi.fn((node, values) => {
    let complete
    const control = {
      initial: { opacity: node.style.opacity, transform: node.style.transform },
      stop: vi.fn(),
      then(callback) {
        complete = callback
      },
      complete() {
        if (!control.stop.mock.calls.length) {
          for (const [key, value] of Object.entries(values)) {
            node.style[key] = Array.isArray(value) ? value.at(-1) : value
          }
        }
        complete?.()
      },
    }
    controls.push(control)
    return control
  })
  vi.stubGlobal('Motion', { animate })
  ;({ primaryTabTransition, enterPrimaryTabView, settingsTransition } =
    await import('../../frontend/src/native/ui/settings-motion.js'))
  ;({ createViewScope } = await import('../../frontend/src/native/views/scope.js'))
  ;({ motionEasing, motionTiming } = await import('../../frontend/src/native/ui/motion.js'))
})

afterEach(() => {
  for (const scope of scopes) scope.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function view() {
  const node = document.createElement('section')
  document.body.append(node)
  const scope = createViewScope()
  scopes.push(scope)
  return { node, scope }
}

function expectSettled(node) {
  expect(node.style.opacity).toBe('1')
  expect(node.style.transform).toBe('')
  expect(node.style.overflow).not.toBe('hidden')
  expect(node.style.overflowX).not.toBe('hidden')
}

describe('EX-18 主标签方向是规范化路径的纯函数', () => {
  it.each([
    ['/', '/gallery', 'forward'],
    ['/gallery', '/', 'backward'],
    ['#/', '#/gallery', 'forward'],
    ['#/gallery', '#/', 'backward'],
    ['/?month=2026-12', '/gallery?month=2026-11', 'forward'],
    ['#/gallery?sort=oldest', '#/?month=2026-12', 'backward'],
    ['#/?from=gallery', '/gallery?from=timeline', 'forward'],
    ['/gallery?from=timeline', '#/?from=gallery', 'backward'],
    ['', '/', 'none'],
    ['', '/gallery', 'none'],
    ['/', '/', 'none'],
    ['/gallery', '/gallery', 'none'],
    ['#/?a=1', '/?a=2', 'none'],
    ['#/gallery?a=1', '/gallery?a=2', 'none'],
    ['/settings', '/', 'none'],
    ['/settings', '/gallery', 'none'],
    ['/settings/site', '/', 'none'],
    ['/account', '/', 'none'],
    ['/account', '/gallery', 'none'],
    ['/post/1', '/', 'none'],
    ['/post/1', '/gallery', 'none'],
    ['/login', '/', 'none'],
    ['/login', '/gallery', 'none'],
    ['/', '/settings', 'none'],
    ['/gallery', '/account', 'none'],
    ['/', '/gallery/1', 'none'],
    ['/gallery-other', '/', 'none'],
    ['#/settings?next=/', '#/gallery?next=/', 'none'],
  ])('EX-18 %s → %s 返回 %s，重复调用无副作用', (from, to, expected) => {
    expect(primaryTabTransition(from, to)).toBe(expected)
    expect(primaryTabTransition(from, to)).toBe(expected)
    expect(animate).not.toHaveBeenCalled()
  })

  it.each([
    ['#/settings', '#/settings/site', 'push'],
    ['#/settings/backup', '#/settings', 'pop'],
    ['#/settings/site', '#/settings/ai', 'replace'],
    ['#/settings/storage', '#/settings/profile', 'replace'],
    ['#/settings', '#/settings', 'none'],
    ['', '#/settings', 'none'],
    ['#/', '#/settings', 'none'],
    ['#/settings', '#/gallery', 'none'],
    ['#/settings/unknown', '#/settings', 'none'],
  ])('EX-18 既有设置过渡 %s → %s 仍为 %s', (from, to, expected) => {
    expect(settingsTransition(from, to)).toBe(expected)
  })
})

describe('EX-19 本地 Motion 主标签入场契约', () => {
  it.each([
    ['forward', 16],
    ['backward', -16],
  ])('EX-19 %s 使用 %ipx、220ms、out 缓动与显式 0px，完成清理 transform', async (kind, offset) => {
    const { node, scope } = view()
    const result = enterPrimaryTabView(node, scope, kind)
    expect(animate).toHaveBeenCalledTimes(1)
    expect(controls[0].initial).toEqual({ opacity: '0', transform: `translateX(${offset}px)` })
    expect(motionTiming.standard).toBe(220)
    expect(motionEasing.out).toEqual([0.23, 1, 0.32, 1])
    expect(animate).toHaveBeenCalledWith(
      node,
      { opacity: 1, transform: 'translateX(0px)' },
      { duration: 0.22, ease: motionEasing.out },
    )
    controls[0].complete()
    await expect(result).resolves.toEqual({ status: 'finished' })
    expectSettled(node)
  })

  it('EX-19 none 立即就位，不调用 Motion，也不残留包含块', async () => {
    const { node, scope } = view()
    await expect(enterPrimaryTabView(node, scope, 'none')).resolves.toEqual({ status: 'finished' })
    expect(animate).not.toHaveBeenCalled()
    expectSettled(node)
  })

  it.each(['detached', 'disposed'])('EX-19 %s 视图不启动入场', async (state) => {
    const { node, scope } = view()
    if (state === 'detached') node.remove()
    else scope.dispose()
    await expect(enterPrimaryTabView(node, scope, 'forward')).resolves.toEqual({ status: 'disposed' })
    expect(animate).not.toHaveBeenCalled()
  })
})

describe('EX-20 打断与 scope 生命周期', () => {
  it('EX-20 dispose 立即取消旧过渡、清理终态并中止 scope 请求', async () => {
    const { node, scope } = view()
    const result = enterPrimaryTabView(node, scope, 'forward')
    scope.dispose()
    expect(scope.signal.aborted).toBe(true)
    expect(controls[0].stop).toHaveBeenCalledTimes(1)
    await expect(result).resolves.toEqual({ status: expect.stringMatching(/^(interrupted|disposed)$/) })
    expectSettled(node)
  })

  it('EX-20 旧 scope 退出后反向入场，迟到完成回调不能修改新页', async () => {
    const oldView = view()
    const oldResult = enterPrimaryTabView(oldView.node, oldView.scope, 'forward')
    oldView.scope.dispose()
    const nextView = view()
    const nextResult = enterPrimaryTabView(nextView.node, nextView.scope, 'backward')
    await expect(oldResult).resolves.toEqual({ status: expect.stringMatching(/^(interrupted|disposed)$/) })
    const initial = nextView.node.style.cssText
    controls[0].complete()
    await Promise.resolve()
    expect(nextView.node.style.cssText).toBe(initial)
    expect(controls[1].stop).not.toHaveBeenCalled()
    controls[1].complete()
    await expect(nextResult).resolves.toEqual({ status: 'finished' })
    expectSettled(oldView.node)
    expectSettled(nextView.node)
  })

  it('EX-20 同一节点反向重入打断旧动画，旧完成不得清除新动画起点', async () => {
    const { node, scope } = view()
    const first = enterPrimaryTabView(node, scope, 'forward')
    const second = enterPrimaryTabView(node, scope, 'backward')
    await expect(first).resolves.toEqual({ status: expect.stringMatching(/^(interrupted|disposed)$/) })
    expect(controls[0].stop).toHaveBeenCalledTimes(1)
    expect(node.style.transform).toBe('translateX(-16px)')
    controls[0].complete()
    await Promise.resolve()
    expect(node.style.transform).toBe('translateX(-16px)')
    expect(node.style.opacity).toBe('0')
    controls[1].complete()
    await expect(second).resolves.toEqual({ status: 'finished' })
    expectSettled(node)
  })
})

describe('EX-24 reduced-motion', () => {
  it.each(['forward', 'backward', 'none'])(
    'EX-24 初始 reduce 的 %s 立即终态且无 Motion 调用',
    async (kind) => {
      preference.matches = true
      const { node, scope } = view()
      await expect(enterPrimaryTabView(node, scope, kind)).resolves.toEqual({ status: 'finished' })
      expect(animate).not.toHaveBeenCalled()
      expectSettled(node)
    },
  )

  it.each(['forward', 'backward'])(
    'EX-24 %s 中途切换 reduce 立即完成并清理，恢复偏好后可再次动画',
    async (kind) => {
      const { node, scope } = view()
      const result = enterPrimaryTabView(node, scope, kind)
      expect(animate).toHaveBeenCalledTimes(1)
      preference.matches = true
      preference.dispatchEvent(new Event('change'))
      await expect(result).resolves.toEqual({ status: 'finished' })
      expect(controls[0].stop).toHaveBeenCalledTimes(1)
      expectSettled(node)
      controls[0].complete()
      expectSettled(node)
      preference.matches = false
      preference.dispatchEvent(new Event('change'))
      const next = enterPrimaryTabView(node, scope, kind === 'forward' ? 'backward' : 'forward')
      expect(animate).toHaveBeenCalledTimes(2)
      controls[1].complete()
      await expect(next).resolves.toEqual({ status: 'finished' })
      expectSettled(node)
    },
  )
})
