import { test, expect, type Page } from '@playwright/test'

// 审查退回的缺口：胶囊的换节点实现把「上一段的目标位置」当新起点，
// 于是连点两个标签时第二段会从上一段终点跳过去。这里只观察用户能看到的连续性。
type NavCall = { initialLeft: number; duration?: number }

declare global {
  interface Window {
    __capsuleProbe: { nav: NavCall[]; slowmo: number }
  }
}

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    const probe = { nav: [] as NavCall[], slowmo: 1 }
    ;(window as unknown as { __capsuleProbe: typeof probe }).__capsuleProbe = probe
    document.addEventListener(
      'load',
      (event) => {
        if (!(event.target instanceof HTMLScriptElement) || !event.target.src.endsWith('/vendor/motion.js'))
          return
        const motion = (window as unknown as { Motion: { animate: (...args: never[]) => unknown } }).Motion
        const original = motion.animate
        ;(motion as unknown as { animate: unknown }).animate = (node: HTMLElement, values: unknown, options: NavCall) => {
          if (node instanceof HTMLElement && node.closest('.nav-segments')) {
            probe.nav.push({
              initialLeft: node.getBoundingClientRect().left,
              duration: (options as { duration?: number }).duration,
            })
            // 只拉长测试中的实际播放时长，录到的 duration 仍是应用传入的真实时长。
            return (original as unknown as (...args: unknown[]) => unknown)(node, values, {
              ...options,
              duration: ((options as { duration?: number }).duration ?? 0) * probe.slowmo,
            })
          }
          return (original as unknown as (...args: unknown[]) => unknown)(node, values, options)
        }
      },
      true,
    )
  })
}

async function login(page: Page) {
  await page.goto('/#/login')
  await page.getByLabel('登录账号', { exact: true }).fill('user1')
  await page.getByLabel('密码', { exact: true }).fill('pass1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible()
  await expect(page.locator('.journal-heading h1')).toHaveText('日常手记')
}

async function indicatorGap(page: Page, href: string) {
  return page.evaluate((target) => {
    const capsule = document.querySelector('.nav-segments-indicator')
    const link = document.querySelector(`.nav-segments a[href="${target}"]`)
    if (!capsule || !link) return Infinity
    return Math.max(
      Math.abs(capsule.getBoundingClientRect().left - link.getBoundingClientRect().left),
      Math.abs(capsule.getBoundingClientRect().width - link.getBoundingClientRect().width),
    )
  }, href)
}

test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference', serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => {
  await installProbe(page)
})

test('审查 P2 连点打断时胶囊从被打断的实际位置接续，而不是从上一段终点起跳', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await login(page)
  expect(await indicatorGap(page, '#/')).toBeLessThanOrEqual(2)

  const result = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    const capsule = () => document.querySelector('.nav-segments-indicator') as HTMLElement
    const link = (href: string) => document.querySelector(`.nav-segments a[href="${href}"]`) as HTMLElement
    const timelineLeft = link('#/').getBoundingClientRect().left
    const galleryLeft = link('#/gallery').getBoundingClientRect().left
    const probe = (window as unknown as { __capsuleProbe: { nav: NavCall[]; slowmo: number } }).__capsuleProbe
    // 180ms 的 out 缓动前几帧就滑过大半，固定等三帧会随机器帧耗时逼近终点；拉长播放让「中途」稳定可测。
    probe.slowmo = 16
    link('#/gallery').click()
    // 让第一段只走一部分，再反向点回去
    for (let i = 0; i < 3; i++) await frame()
    const mid = capsule().getBoundingClientRect().left
    link('#/').click()
    // hash 路由的更新不是离散事件，第二段的布局副作用要等一帧才跑完
    for (let i = 0; i < 2; i++) await frame()
    return { timelineLeft, galleryLeft, mid, nav: probe.nav.map((call) => ({ ...call })) }
  })

  // 阳性对照：第一段确实被打断在半路上
  expect(result.mid).toBeGreaterThan(result.timelineLeft + 2)
  expect(result.mid).toBeLessThan(result.galleryLeft - 2)
  expect(result.nav).toHaveLength(2)
  expect(result.nav[0].duration).toBe(0.18)
  expect(result.nav[1].duration).toBe(0.18)
  // 第二段的起点要接上打断时采到的位置：两者之间只允许一帧动画的推进量。
  // 端点式起点会偏离这段滑移的整个剩余距离，容差 20px 足以区分（单段约 76px）。
  const tolerance = 20
  expect(Math.abs(result.nav[1].initialLeft - result.mid)).toBeLessThanOrEqual(tolerance)
  expect(Math.abs(result.galleryLeft - result.mid)).toBeGreaterThan(tolerance)

  await expect(page.locator('.journal-heading h1')).toHaveText('日常手记')
  // 第二段滑移结束后要精确落在当前标签上
  await expect.poll(() => indicatorGap(page, '#/')).toBeLessThanOrEqual(2)
  await expect(page.locator('.nav-segments a[href="#/"]')).toHaveAttribute('aria-current', 'page')
  expect(errors).toEqual([])
})

test('审查 P2 打断后继续点击仍然能落到当前标签，且不残留动画', async ({ page }) => {
  await login(page)
  const settled = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    const capsule = () => document.querySelector('.nav-segments-indicator') as HTMLElement
    const link = (href: string) => document.querySelector(`.nav-segments a[href="${href}"]`) as HTMLElement
    for (const href of ['#/gallery', '#/', '#/gallery', '#/']) {
      link(href).click()
      for (let i = 0; i < 3; i++) await frame()
    }
    for (let i = 0; i < 30; i++) await frame()
    const node = capsule()
    return {
      left: node.getBoundingClientRect().left,
      target: link('#/').getBoundingClientRect().left,
      // 终点允许用等价样式表达（none / 零位移矩阵），只看渲染出的位移
      computed: getComputedStyle(node).transform,
      animations: node.getAnimations().length,
    }
  })
  expect(Math.abs(settled.left - settled.target)).toBeLessThanOrEqual(2)
  const translateX =
    settled.computed === 'none' ? 0 : Number(settled.computed.split(',')[4] ?? Number.NaN)
  expect(Math.abs(translateX)).toBeLessThanOrEqual(0.5)
  expect(settled.animations).toBe(0)
  await expect(page.locator('.journal-heading h1')).toHaveText('日常手记')
})
