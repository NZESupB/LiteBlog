import { test, expect, type Page, type Route } from '@playwright/test'

type MotionCall = {
  node: HTMLElement
  kind: 'page' | 'nav' | 'other'
  hash: string
  started: number
  initialLeft: number
  initial: { opacity: string; transform: string }
  values: Record<string, unknown>
  options: { duration?: number; ease?: number[] }
}
type FetchCall = { path: string; started: number; settled: boolean; aborted: boolean }
type Probe = {
  motion: MotionCall[]
  requests: FetchCall[]
  scrolls: { top?: number; behavior?: string; hash: string }[]
}
declare global {
  interface Window {
    __primaryMotionProbe: Probe
  }
}

const galleryImages = Array.from({ length: 37 }, (_, index) => ({
  id: 18000 + index,
  type: 'image',
  url: '/images/journal-cover.jpg',
  created_at: index < 36 ? '2026-12-04 12:00:00' : '2026-11-04 12:00:00',
  author: 'user1',
}))
const posts = Array.from({ length: 16 }, (_, index) => ({
  id: 19000 + index,
  content: `切页定位测试 ${index + 1}\n\n${'日常内容，用于验证自然文档滚动。'.repeat(16)}`,
  created_at: index < 12 ? '2026-12-04 12:00:00' : '2026-11-04 12:00:00',
  updated_at: index < 12 ? '2026-12-04 12:00:00' : '2026-11-04 12:00:00',
  user_id: 1,
  author: 'user1',
  avatarUrl: null,
  public_text: 1,
  public_images: 1,
  canEdit: false,
  images: [],
  reactions: [],
}))

async function installProbe(page: Page) {
  await page.addInitScript(() => {
    const probe: Probe = { motion: [], requests: [], scrolls: [] }
    window.__primaryMotionProbe = probe
    // 捕获本地脚本加载后、应用模块启动前的真实调用；不替换动画或改变时钟。
    document.addEventListener(
      'load',
      (event) => {
        if (!(event.target instanceof HTMLScriptElement) || !event.target.src.endsWith('/vendor/motion.js'))
          return
        const motion = (
          window as unknown as {
            Motion: {
              animate: (
                node: HTMLElement,
                values: MotionCall['values'],
                options: MotionCall['options'],
              ) => unknown
            }
          }
        ).Motion
        const original = motion.animate
        motion.animate = (node, values, options) => {
          if (node instanceof HTMLElement) {
            const kind =
              node.matches('.journal-heading') || node.querySelector('.journal-heading')
                ? 'page'
                : node.closest('.nav-segments')
                  ? 'nav'
                  : 'other'
            probe.motion.push({
              node,
              kind,
              hash: location.hash,
              started: performance.now(),
              initialLeft: node.getBoundingClientRect().left,
              initial: { opacity: node.style.opacity, transform: node.style.transform },
              values,
              options,
            })
          }
          return original(node, values, options)
        }
      },
      true,
    )
    const originalFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname
      if (path !== '/api/gallery' && path !== '/api/posts') return originalFetch(input, init)
      const signal = init?.signal || (input instanceof Request ? input.signal : undefined)
      const call: FetchCall = {
        path,
        started: performance.now(),
        settled: false,
        aborted: Boolean(signal?.aborted),
      }
      probe.requests.push(call)
      signal?.addEventListener(
        'abort',
        () => {
          call.aborted = true
        },
        { once: true },
      )
      try {
        return await originalFetch(input, init)
      } finally {
        call.settled = true
      }
    }
    const originalScroll = window.scrollTo.bind(window)
    window.scrollTo = ((first: ScrollToOptions | number, second?: number) => {
      if (typeof first === 'number') {
        probe.scrolls.push({ top: second, hash: location.hash })
        originalScroll(first, second || 0)
      } else {
        probe.scrolls.push({ top: first.top, behavior: first.behavior, hash: location.hash })
        originalScroll(first)
      }
    }) as typeof window.scrollTo
  })
}

async function fixtures(page: Page) {
  await page.route('**/api/posts?*', (route) =>
    route.fulfill({
      json: { posts, hasMore: false, nextCursor: null, total: posts.length },
    }),
  )
  await page.route('**/api/posts/archive?*', (route) =>
    route.fulfill({
      json: {
        months: [
          { month: '2026-12', count: 12 },
          { month: '2026-11', count: 4 },
        ],
        total: 16,
      },
    }),
  )
  await page.route('**/api/gallery', (route) => route.fulfill({ json: { images: galleryImages } }))
}

async function login(page: Page) {
  await page.goto('/#/login')
  await page.getByLabel('登录账号', { exact: true }).fill('user1')
  await page.getByLabel('密码', { exact: true }).fill('pass1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible()
  await expect(page.locator('.journal-heading h1')).toHaveText('日常手记')
  await expect(page.locator('.post')).toHaveCount(posts.length)
}

function tab(page: Page, name: '相册' | '时间轴') {
  const mobile = (page.viewportSize()?.width || 1280) < 560
  return page.locator(mobile ? '.mobile-nav' : '.nav-segments').getByRole('link', { name, exact: true })
}

async function resetProbe(page: Page) {
  await page.evaluate(() => {
    window.__primaryMotionProbe.motion.length = 0
    window.__primaryMotionProbe.requests.length = 0
    window.__primaryMotionProbe.scrolls.length = 0
  })
}

async function calls(page: Page, kind: MotionCall['kind']) {
  return page.evaluate(
    (value) =>
      window.__primaryMotionProbe.motion
        .filter((call) => call.kind === value)
        .map(({ node, ...call }) => ({
          ...call,
          connected: node.isConnected,
          opacity: getComputedStyle(node).opacity,
          transform: node.style.transform,
          left: node.getBoundingClientRect().left,
        })),
    kind,
  )
}

async function expectRest(page: Page, title: string) {
  await expect(page.locator('.journal-heading h1')).toHaveText(title)
  await expect(page.locator('.journal-heading')).toHaveCount(1)
  await expect
    .poll(() =>
      page.locator('.journal-heading').evaluate((heading) => {
        let node: HTMLElement | null = heading as HTMLElement
        while (node && node !== document.body) {
          const style = getComputedStyle(node)
          if (
            style.opacity !== '1' ||
            style.transform !== 'none' ||
            style.overflowY === 'hidden' ||
            style.overflowX === 'hidden'
          )
            return false
          node = node.parentElement
        }
        return true
      }),
    )
    .toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}

// 逐帧采样真实布局，不为通过测试固定定位、不注入高度或禁用过渡。
async function sampleFrames(page: Page, milliseconds = 280) {
  return page.evaluate(async (duration) => {
    const frames: {
      overflow: boolean
      fixed: Record<string, { x: number; y: number; width: number; bottom: number }>
    }[] = []
    const start = performance.now()
    do {
      const fixed: (typeof frames)[number]['fixed'] = {}
      for (const selector of ['.mobile-nav', '.archive-outline', '.archive-rail', '.to-top']) {
        const node = document.querySelector<HTMLElement>(selector)
        if (!node || !node.getClientRects().length) continue
        const box = node.getBoundingClientRect()
        fixed[selector] = { x: box.x, y: box.y, width: box.width, bottom: innerHeight - box.bottom }
      }
      frames.push({ overflow: document.documentElement.scrollWidth > innerWidth + 1, fixed })
      await new Promise(requestAnimationFrame)
    } while (performance.now() - start < duration)
    return frames
  }, milliseconds)
}

async function fixedBoxes(page: Page) {
  return (await sampleFrames(page, 0))[0].fixed
}

function expectStable(
  frames: Awaited<ReturnType<typeof sampleFrames>>,
  baseline: Awaited<ReturnType<typeof fixedBoxes>>,
  selectors: string[],
) {
  expect(frames.length).toBeGreaterThan(1)
  expect(frames.every((frame) => !frame.overflow)).toBe(true)
  for (const selector of selectors) {
    expect(baseline[selector], `${selector} 基准必须存在`).toBeDefined()
    const boxes = frames.map((frame) => frame.fixed[selector]).filter(Boolean)
    expect(boxes.length, `${selector} 至少有两个可见帧`).toBeGreaterThan(1)
    for (const box of boxes) {
      expect(Math.abs(box.x - baseline[selector].x), `${selector} 横向漂移`).toBeLessThanOrEqual(1)
      expect(Math.abs(box.y - baseline[selector].y), `${selector} 纵向漂移`).toBeLessThanOrEqual(1)
      expect(Math.abs(box.width - baseline[selector].width)).toBeLessThanOrEqual(1)
    }
  }
}

async function expectSticky(page: Page, selector: string) {
  const heading = page.locator(selector).first()
  await expect(heading).toHaveCSS('position', 'sticky')
  await heading.evaluate((node) => {
    const top = parseFloat(getComputedStyle(node).top)
    window.scrollTo({ top: scrollY + node.getBoundingClientRect().top - top + 100, behavior: 'instant' })
  })
  const frames = await page.evaluate(async (target) => {
    const node = document.querySelector(target)!
    const positions = []
    for (let i = 0; i < 3; i++) {
      await new Promise(requestAnimationFrame)
      positions.push({
        actual: node.getBoundingClientRect().top,
        expected: parseFloat(getComputedStyle(node).top),
      })
      window.scrollBy({ top: 50, behavior: 'instant' })
    }
    return positions
  }, selector)
  for (const frame of frames) expect(Math.abs(frame.actual - frame.expected)).toBeLessThanOrEqual(1)
}

test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference', serviceWorkers: 'block' })
test.beforeEach(async ({ page }) => {
  await installProbe(page)
  await fixtures(page)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`EX-19 ${colorScheme} 双向本地入场，显式终值并清理包含块`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await login(page)
    await resetProbe(page)
    for (const [name, title, offset] of [
      ['相册', '相册', 16],
      ['时间轴', '日常手记', -16],
    ] as const) {
      await tab(page, name).click()
      await expect.poll(async () => (await calls(page, 'page')).length).toBe(1)
      const [call] = await calls(page, 'page')
      expect(call.initial).toEqual({ opacity: '0', transform: `translateX(${offset}px)` })
      expect(call.values).toEqual({ opacity: 1, transform: 'translateX(0px)' })
      expect(call.options).toMatchObject({ duration: 0.22, ease: [0.23, 1, 0.32, 1] })
      await expectRest(page, title)
      expect((await calls(page, 'page'))[0].transform).toBe('')
      await resetProbe(page)
    }
    expect(await page.locator('script[src="/vendor/motion.js"]').count()).toBe(1)
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
  })
}

test('EX-20 220ms 内相册→时间轴→相册，最终无双页、白屏及 pageerror', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await login(page)
  await resetProbe(page)
  // DOM click 不会等待正在移动的目标稳定；每次等待目标标题挂载后立即再次点击。
  await page.evaluate(async () => {
    for (const [href, title] of [
      ['#/gallery', '相册'],
      ['#/', '日常手记'],
      ['#/gallery', '相册'],
    ]) {
      document.querySelector<HTMLAnchorElement>(`.nav-segments a[href="${href}"]`)!.click()
      for (
        let frame = 0;
        frame < 60 && document.querySelector('.journal-heading h1')?.textContent !== title;
        frame++
      ) {
        await new Promise(requestAnimationFrame)
      }
      if (document.querySelector('.journal-heading h1')?.textContent !== title)
        throw new Error(`未挂载 ${title}`)
    }
  })
  const transitions = await calls(page, 'page')
  expect(transitions).toHaveLength(3)
  expect(transitions[1].started - transitions[0].started).toBeLessThan(220)
  expect(transitions[2].started - transitions[1].started).toBeLessThan(220)
  await expect(page).toHaveURL(/#\/gallery$/)
  await expectRest(page, '相册')
  await sampleFrames(page)
  await expectRest(page, '相册')
  expect(errors).toEqual([])
})

for (const destination of ['gallery', 'timeline'] as const) {
  test(`EX-21 ${destination} 请求延迟600ms，壳先入场且数据到达不二次入场`, async ({ page }) => {
    await login(page)
    if (destination === 'timeline') {
      await tab(page, '相册').click()
      await expectRest(page, '相册')
    }
    await resetProbe(page)
    const pattern = destination === 'gallery' ? '**/api/gallery' : '**/api/posts?*'
    const path = destination === 'gallery' ? '/api/gallery' : '/api/posts'
    let released = false
    await page.route(pattern, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      released = true
      await route.fulfill({
        json:
          destination === 'gallery'
            ? { images: galleryImages }
            : { posts, hasMore: false, nextCursor: null, total: posts.length },
      })
    })
    await tab(page, destination === 'gallery' ? '相册' : '时间轴').click()
    const title = destination === 'gallery' ? '相册' : '日常手记'
    await expect(page.locator('.journal-heading h1')).toHaveText(title)
    await expect(page.locator('.journal-heading h1')).toBeVisible()
    await expect(
      page.locator(destination === 'gallery' ? 'main [role="status"]' : '.load-more'),
    ).toContainText('正在读取…')
    expect(released, '壳与加载态必须先于600ms响应可见').toBe(false)
    const pending = await page.evaluate(
      (target) => window.__primaryMotionProbe.requests.filter((call) => call.path === target),
      path,
    )
    expect(pending).toHaveLength(1)
    expect(pending[0].settled).toBe(false)
    const beforeData = await calls(page, 'page')
    expect(beforeData).toHaveLength(1)
    expect(beforeData[0].started - pending[0].started).toBeLessThan(600)
    await expectRest(page, title)
    await expect(
      page.locator(destination === 'gallery' ? '.gallery-month-heading' : '.day-group'),
    ).toHaveCount(2)
    if (destination === 'gallery') await expect(page.locator('.media-tile')).toHaveCount(galleryImages.length)
    else await expect(page.locator('.post')).toHaveCount(posts.length)
    await sampleFrames(page)
    expect(await calls(page, 'page')).toHaveLength(1)
    await expectRest(page, title)
  })
}

test('EX-21 慢相册离页中止请求，放行旧响应仍留在时间轴', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await login(page)
  let release: () => void = () => {}
  let received: (route: Route) => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const requested = new Promise<Route>((resolve) => {
    received = resolve
  })
  let completed: () => void = () => {}
  let deliveryError: unknown
  const handled = new Promise<void>((resolve) => {
    completed = resolve
  })
  await page.route('**/api/gallery', async (route) => {
    received(route)
    try {
      await gate
      await route.fulfill({ json: { images: galleryImages } })
    } catch (error) {
      deliveryError = error
    } finally {
      completed()
    }
  })
  try {
    await tab(page, '相册').click()
    await requested
    await expect(page.getByRole('status').filter({ hasText: '正在读取…' })).toBeVisible()
    await tab(page, '时间轴').click()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__primaryMotionProbe.requests.filter((call) => call.path === '/api/gallery').at(-1)
              ?.aborted,
        ),
      )
      .toBe(true)
    release()
    await handled
    // 浏览器已中止时允许拦截器拒绝投递；其他故障仍显式失败。
    if (deliveryError) expect(String(deliveryError)).toMatch(/abort|cancel|closed/i)
    await expectRest(page, '日常手记')
    await sampleFrames(page)
    await expect(page.locator('.gallery-page, .gallery-month-heading')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 320, height: 720 },
]) {
  test(`EX-22 ${viewport.width}px 切页即时归顶，fixed/sticky稳定且无横溢`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await login(page)
    await expect(page.locator(viewport.width >= 1080 ? '.archive-outline' : '.archive-rail')).toBeVisible()
    const baseline = await fixedBoxes(page)
    await page.evaluate(() => window.scrollTo({ top: 800, behavior: 'instant' }))
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(600)
    await expect(page.locator('.site-header')).toHaveClass(/is-scrolled/)
    if (viewport.width >= 560) await expect(page.locator('#headerWrite')).toBeVisible()
    const toTop = page.getByRole('button', { name: '回到顶部', exact: true })
    await expect(toTop).toBeVisible()
    await expect(toTop).toHaveCSS('position', 'fixed')
    const scrolledBaseline = await fixedBoxes(page)
    await expectSticky(page, '.date-divider')
    await resetProbe(page)
    await tab(page, '相册').click()
    const outbound = await sampleFrames(page)
    expect(outbound.every((frame) => !frame.overflow)).toBe(true)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0)
    await expect(page.locator('#headerWrite')).not.toBeVisible()
    await expectRest(page, '相册')
    await expect(page.locator('.gallery-month-heading')).toHaveCount(2)
    await expectSticky(page, '.gallery-month-heading')
    await tab(page, '时间轴').click()
    const inbound = await sampleFrames(page)
    expectStable(inbound, baseline, [viewport.width >= 1080 ? '.archive-outline' : '.archive-rail'])
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0)
    await expectRest(page, '日常手记')
    const scrolls = await page.evaluate(() => window.__primaryMotionProbe.scrolls)
    for (const hash of ['#/gallery', '#/']) {
      expect(
        scrolls.some((call) => call.hash === hash && call.top === 0 && call.behavior === 'instant'),
      ).toBe(true)
    }
    await expectSticky(page, '.date-divider')
    await page.evaluate(() => window.scrollTo({ top: 800, behavior: 'instant' }))
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(600)
    await expect(toTop).toBeVisible()
    await expect(toTop).toHaveCSS('position', 'fixed')
    await page.evaluate(() => window.scrollBy({ top: 80, behavior: 'instant' }))
    const scrolled = await sampleFrames(page, 60)
    expectStable(scrolled, baseline, [viewport.width >= 1080 ? '.archive-outline' : '.archive-rail'])
    expectStable(scrolled, scrolledBaseline, ['.to-top'])
  })
}

async function indicator(page: Page) {
  // 不把 active 链接的背景变化当作独立胶囊滑动，也不约束新节点的 class 名。
  const result = page.locator('.nav-segments > :not(a)')
  await expect(result).toHaveCount(1)
  return result
}

for (const destination of ['gallery', 'timeline'] as const) {
  test(`EX-22 ${destination} 入场未结束时滚动，sticky仍正确吸顶`, async ({ page }) => {
    await login(page)
    if (destination === 'timeline') {
      await tab(page, '相册').click()
      await expectRest(page, '相册')
    }
    await resetProbe(page)
    const result = await page.evaluate(async (target) => {
      const selector = target === 'gallery' ? '.gallery-month-heading' : '.date-divider'
      const href = target === 'gallery' ? '#/gallery' : '#/'
      document.querySelector<HTMLAnchorElement>(`.nav-segments a[href="${href}"]`)!.click()
      const deadline = performance.now() + 1000
      while (!document.querySelector(selector) && performance.now() < deadline) {
        await new Promise(requestAnimationFrame)
      }
      const node = document.querySelector<HTMLElement>(selector)
      const call = window.__primaryMotionProbe.motion.find((item) => item.kind === 'page')
      if (!node || !call) return { observed: false, frames: [] }
      const top = parseFloat(getComputedStyle(node).top)
      window.scrollTo({ top: scrollY + node.getBoundingClientRect().top - top + 100, behavior: 'instant' })
      const frames = []
      do {
        await new Promise(requestAnimationFrame)
        frames.push({
          elapsed: performance.now() - call.started,
          actual: node.getBoundingClientRect().top,
          expected: top,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
        })
      } while (performance.now() - call.started < 280)
      return { observed: true, frames }
    }, destination)
    expect(result.observed, '必须实际启动页面入场并挂载sticky标题').toBe(true)
    expect(
      result.frames.some((frame) => frame.elapsed < 220),
      '覆盖入场进行中的帧',
    ).toBe(true)
    expect(
      result.frames.some((frame) => frame.elapsed >= 220),
      '覆盖入场结束后的帧',
    ).toBe(true)
    for (const frame of result.frames) {
      expect(Math.abs(frame.actual - frame.expected)).toBeLessThanOrEqual(1)
      expect(frame.overflow).toBe(false)
    }
    await expectRest(page, destination === 'gallery' ? '相册' : '日常手记')
  })
}

async function expectIndicatorAt(page: Page, name: '时间轴' | '相册') {
  const capsule = await indicator(page)
  await expect(capsule).toBeVisible()
  await expect(tab(page, name)).toHaveAttribute('aria-current', 'page')
  await expect
    .poll(async () => {
      const box = await capsule.boundingBox(),
        link = await tab(page, name).boundingBox()
      return box && link ? Math.max(Math.abs(box.x - link.x), Math.abs(box.width - link.width)) : Infinity
    })
    .toBeLessThanOrEqual(2)
}

test('EX-23 桌面胶囊双向180ms/out滑动，非主路由隐藏与返回直接落位', async ({ page }) => {
  await login(page)
  await expectIndicatorAt(page, '时间轴')
  for (const name of ['相册', '时间轴'] as const) {
    await resetProbe(page)
    await tab(page, name).click()
    await expect.poll(async () => (await calls(page, 'nav')).length).toBe(1)
    const [call] = await calls(page, 'nav')
    expect(call.options).toMatchObject({ duration: 0.18, ease: [0.23, 1, 0.32, 1] })
    await expectIndicatorAt(page, name)
    const [settled] = await calls(page, 'nav')
    const travel = settled.left - settled.initialLeft
    expect(name === '相册' ? travel : -travel).toBeGreaterThan(0)
  }
  await page.route('**/api/posts/19000', (route) => route.fulfill({ json: { post: posts[0] } }))
  for (const path of ['/settings', '/account', '/post/19000']) {
    await page.evaluate((route) => {
      location.hash = `#${route}`
    }, path)
    await expect(page).toHaveURL(new RegExp(`#${path}$`))
    await expect(page.locator('.nav-segments a[aria-current="page"]')).toHaveCount(0)
    await expect(page.locator('.nav-segments > :not(a)')).not.toBeVisible()
    await resetProbe(page)
    await tab(page, '相册').click()
    await expectIndicatorAt(page, '相册')
    expect(await calls(page, 'nav')).toHaveLength(0)
    expect(await calls(page, 'page')).toHaveLength(0)
  }
})

test('EX-18 EX-23 公开站点访客从登录页进入主标签，胶囊先隐藏再直接落位', async ({ page }) => {
  await page.route('**/api/site', (route) =>
    route.fulfill({
      json: { title: '公开测试手记', anniversary: '', privateMode: false, user: null, reactionEmojis: [] },
    }),
  )
  await page.goto('/#/login')
  await expect(page.getByLabel('登录账号', { exact: true })).toBeVisible()
  await expect(page.locator('.nav-segments a[aria-current="page"]')).toHaveCount(0)
  await expect(page.locator('.nav-segments > :not(a)')).not.toBeVisible()
  await resetProbe(page)
  await tab(page, '相册').click()
  await expectRest(page, '相册')
  await expectIndicatorAt(page, '相册')
  expect(await calls(page, 'nav')).toHaveLength(0)
  expect(await calls(page, 'page')).toHaveLength(0)
})

for (const hash of ['#/', '#/gallery']) {
  test(`EX-18 EX-23 首次直达${hash}页面与桌面胶囊不补播`, async ({ page }) => {
    await login(page)
    await page.goto(`/${hash}`)
    await page.reload()
    await expectRest(page, hash === '#/' ? '日常手记' : '相册')
    await expectIndicatorAt(page, hash === '#/' ? '时间轴' : '相册')
    expect(await calls(page, 'page')).toHaveLength(0)
    expect(await calls(page, 'nav')).toHaveLength(0)
  })
}

test('EX-23 移动底栏在双向过渡每帧保持底部位置且无横溢', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page)
  await expect(page.locator('.mobile-nav')).toHaveCSS('position', 'fixed')
  const baseline = await fixedBoxes(page)
  expect(baseline['.mobile-nav'].bottom).toBeGreaterThanOrEqual(0)
  expect(baseline['.mobile-nav'].bottom).toBeLessThanOrEqual(40)
  for (const name of ['相册', '时间轴'] as const) {
    await tab(page, name).click()
    expectStable(await sampleFrames(page), baseline, ['.mobile-nav'])
    await expect(tab(page, name)).toHaveAttribute('aria-current', 'page')
    await expectRest(page, name === '相册' ? '相册' : '日常手记')
  }
})

for (const width of [1280, 390]) {
  test(`EX-24 ${width}px 初始reduce双向立即落定且导航可交互`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await login(page)
    await resetProbe(page)
    for (const name of ['相册', '时间轴'] as const) {
      await tab(page, name).click()
      await expectRest(page, name === '相册' ? '相册' : '日常手记')
      expect(await calls(page, 'page')).toHaveLength(0)
      expect(await calls(page, 'nav')).toHaveLength(0)
      if (width >= 560) await expectIndicatorAt(page, name)
      await expect(tab(page, name)).toHaveAttribute('aria-current', 'page')
    }
  })
}

test('EX-24 运行时切换reduce将进行中的页面与胶囊立即收尾', async ({ page }) => {
  await login(page)
  await resetProbe(page)
  // 点击后立即切系统偏好，不通过等待220ms制造“已经完成”的假阳性。
  await tab(page, '相册').evaluate((node: HTMLAnchorElement) => node.click())
  await page.waitForFunction(
    () => window.__primaryMotionProbe.motion.some((call) => call.kind === 'page'),
    undefined,
    { timeout: 1000 },
  )
  const before = await calls(page, 'page')
  expect(before).toHaveLength(1)
  expect(await calls(page, 'nav')).toHaveLength(1)
  expect(
    await page.evaluate(
      () =>
        performance.now() - window.__primaryMotionProbe.motion.find((call) => call.kind === 'page')!.started,
    ),
  ).toBeLessThan(220)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => new Promise(requestAnimationFrame))
  const state = await calls(page, 'page')
  expect(state[0].opacity).toBe('1')
  expect(state[0].transform).toBe('')
  const capsuleBox = await page.locator('.nav-segments > :not(a)').boundingBox()
  const activeBox = await tab(page, '相册').boundingBox()
  expect(capsuleBox).not.toBeNull()
  expect(activeBox).not.toBeNull()
  expect(Math.abs(capsuleBox!.x - activeBox!.x)).toBeLessThanOrEqual(2)
  await expectIndicatorAt(page, '相册')
  await expectRest(page, '相册')
  await resetProbe(page)
  await tab(page, '时间轴').click()
  expect(await calls(page, 'page')).toHaveLength(0)
  expect(await calls(page, 'nav')).toHaveLength(0)
  await expectRest(page, '日常手记')
})

for (const entry of ['direct', 'click']) {
  test(`EX-25 私密访客${entry}进入相册重定向且无循环，页面保持交互`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/api/site', (route) =>
      route.fulfill({
        json: { title: '私密测试手记', anniversary: '', privateMode: true, user: null, reactionEmojis: [] },
      }),
    )
    await page.goto(entry === 'direct' ? '/#/gallery' : '/#/')
    if (entry === 'click') {
      await expectRest(page, '日常手记')
      await resetProbe(page)
      await tab(page, '相册').click()
    }
    await expect(page).toHaveURL(/#\/$/)
    await expectRest(page, '日常手记')
    await expect(page.locator('.gallery-month-heading')).toHaveCount(0)
    await sampleFrames(page, 650)
    await expect(page).toHaveURL(/#\/$/)
    expect((await calls(page, 'page')).length).toBeLessThanOrEqual(2)
    expect(
      await page.evaluate(() =>
        window.__primaryMotionProbe.requests.filter((call) => call.path === '/api/gallery'),
      ),
    ).toHaveLength(0)
    await page.locator('.site-nav').getByRole('link', { name: '登录', exact: true }).click()
    await expect(page.getByLabel('登录账号', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
  })
}
