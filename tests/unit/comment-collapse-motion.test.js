import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let animateCollapse, resetCollapse, disposeAnimations, motionEasing, motionTiming
let animate, preference, controls

beforeEach(async () => {
  vi.resetModules()
  controls = []
  preference = new EventTarget()
  preference.matches = false
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => preference),
  )
  animate = vi.fn((node, values, options) => {
    let complete
    const control = {
      node,
      values,
      options,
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
  ;({ animateCollapse, resetCollapse, disposeAnimations, motionEasing, motionTiming } =
    await import('../../frontend/src/native/ui/motion.js'))
})

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function createCollapsible(naturalHeight = 144) {
  let liveHeight = naturalHeight
  const container = document.createElement('div')
  const content = document.createElement('form')
  container.append(content)
  document.body.append(container)
  vi.spyOn(container, 'getBoundingClientRect').mockImplementation(() => {
    const height = container.style.height === 'auto' ? naturalHeight : liveHeight
    return {
      width: 600,
      height,
      top: 0,
      left: 0,
      right: 600,
      bottom: height,
      x: 0,
      y: 0,
      toJSON() {},
    }
  })
  return {
    container,
    content,
    setLiveHeight(value) {
      liveHeight = value
    },
  }
}

describe('animateCollapse 评论展开/收起动效契约', () => {
  it('展开时同步驱动高度、位移缩放与透明度，完成后清空内联样式不截断增高', async () => {
    const { container, content } = createCollapsible(148)
    const onComplete = vi.fn()
    const promise = animateCollapse(container, true, { content, onComplete })

    expect(motionTiming.commentOpen).toBe(260)
    expect(motionTiming.commentClose).toBe(200)
    expect(animate).toHaveBeenCalledTimes(3)
    expect(container.style.overflow).toBe('hidden')
    expect(container.style.height).toBe('0px')
    expect(animate).toHaveBeenNthCalledWith(
      1,
      container,
      { height: ['0px', '148px'] },
      { duration: 0.26, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      2,
      content,
      { transform: ['translateY(-8px) scale(0.985)', 'translateY(0px) scale(1)'] },
      { duration: 0.26, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      3,
      content,
      { opacity: [0, 1] },
      { duration: Math.round(260 * 0.78) / 1000, ease: motionEasing.fadeInFast },
    )

    for (const control of controls) control.complete()
    await expect(promise).resolves.toEqual({ status: 'finished' })
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')
    expect(container.style.willChange).toBe('')
    expect(content.style.opacity).toBe('')
    expect(content.style.transform).toBe('')
    expect(content.style.transformOrigin).toBe('')
    expect(content.style.willChange).toBe('')
  })

  it('收起时平滑归零并等待完成回调，收起完毕保持 0px 等待 React 卸载防闪屏', async () => {
    const { container, content } = createCollapsible(140)
    const onComplete = vi.fn()
    const promise = animateCollapse(container, false, { content, onComplete })

    expect(animate).toHaveBeenCalledTimes(3)
    expect(animate).toHaveBeenNthCalledWith(
      1,
      container,
      { height: ['140px', '0px'] },
      { duration: 0.2, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      2,
      content,
      { transform: ['translateY(0px) scale(1)', 'translateY(-6px) scale(0.985)'] },
      { duration: 0.2, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      3,
      content,
      { opacity: [1, 0] },
      { duration: Math.round(200 * 0.72) / 1000, ease: motionEasing.fadeInFast },
    )

    for (const control of controls) control.complete()
    await expect(promise).resolves.toEqual({ status: 'finished' })
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(container.style.height).toBe('0px')
    expect(container.style.overflow).toBe('hidden')

    resetCollapse(container)
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')
    expect(content.style.opacity).toBe('')
    expect(content.style.transform).toBe('')
  })

  it('收起途中打断反向展开：从实时高度与 matrix 变换无缝衔接，不触发旧收起回调', async () => {
    const { container, content, setLiveHeight } = createCollapsible(150)
    const onCloseComplete = vi.fn()
    const closePromise = animateCollapse(container, false, { content, onComplete: onCloseComplete })

    // 模拟收起进行到一半时的实时几何与计算样式
    setLiveHeight(68)
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      opacity: '0.42',
      transform: 'matrix(0.992, 0, 0, 0.992, 0, -3.5)',
    })

    const onOpenComplete = vi.fn()
    const openPromise = animateCollapse(container, true, { content, onComplete: onOpenComplete })

    // 旧收起通道被中断且不会执行卸载回调
    expect(controls[0].stop).toHaveBeenCalledTimes(1)
    expect(controls[1].stop).toHaveBeenCalledTimes(1)
    expect(controls[2].stop).toHaveBeenCalledTimes(1)
    await expect(closePromise).resolves.toEqual({ status: 'interrupted' })
    expect(onCloseComplete).not.toHaveBeenCalled()

    // 新展开通道从实时高度、透明度与解析后的 translateY/scale 起点出发
    expect(animate).toHaveBeenNthCalledWith(
      4,
      container,
      { height: ['68px', '150px'] },
      { duration: 0.26, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      5,
      content,
      { transform: ['translateY(-3.5px) scale(0.992)', 'translateY(0px) scale(1)'] },
      { duration: 0.26, ease: motionEasing.out },
    )
    expect(animate).toHaveBeenNthCalledWith(
      6,
      content,
      { opacity: [0.42, 1] },
      { duration: Math.round(260 * 0.78) / 1000, ease: motionEasing.fadeInFast },
    )

    for (const control of controls.slice(3)) control.complete()
    await expect(openPromise).resolves.toEqual({ status: 'finished' })
    expect(onOpenComplete).toHaveBeenCalledTimes(1)
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')
  })

  it('开启 prefers-reduced-motion 时跳过动画立即落定并触发回调', async () => {
    preference.matches = true
    const { container, content } = createCollapsible(140)
    const openDone = vi.fn()
    await expect(animateCollapse(container, true, { content, onComplete: openDone })).resolves.toEqual({
      status: 'finished',
    })
    expect(animate).not.toHaveBeenCalled()
    expect(openDone).toHaveBeenCalledTimes(1)
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')

    const closeDone = vi.fn()
    await expect(animateCollapse(container, false, { content, onComplete: closeDone })).resolves.toEqual({
      status: 'finished',
    })
    expect(animate).not.toHaveBeenCalled()
    expect(closeDone).toHaveBeenCalledTimes(1)
    expect(container.style.height).toBe('0px')
  })

  it('取消动画后下一帧再落定一次，覆盖 Motion stop 的延迟写回', () => {
    const frames = []
    vi.stubGlobal('requestAnimationFrame', (callback) => {
      frames.push(callback)
      return frames.length
    })
    const { container, content } = createCollapsible(140)
    const promise = animateCollapse(container, false, { content })
    for (const control of controls) {
      control.stop.mockImplementation(() => {
        frames.push(() => {
          container.style.height = '96px'
          container.style.overflow = 'hidden'
          content.style.opacity = '0.6'
        })
      })
    }

    resetCollapse(container)
    expect(container.style.height).toBe('')
    expect(content.style.opacity).toBe('')

    // 先执行 Motion 的延迟写回，再执行 resetCollapse 排定的落定帧
    while (frames.length) frames.shift()()
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')
    expect(content.style.opacity).toBe('')
    expect(content.style.transform).toBe('')
    return expect(promise).resolves.toEqual({ status: 'interrupted' })
  })

  it('disposeAnimations 会取消进行中的折叠动画且不触发 onComplete', async () => {
    const { container, content } = createCollapsible(140)
    const onComplete = vi.fn()
    const promise = animateCollapse(container, false, { content, onComplete })
    disposeAnimations(container)
    await expect(promise).resolves.toEqual({ status: 'disposed' })
    expect(onComplete).not.toHaveBeenCalled()
  })
})
