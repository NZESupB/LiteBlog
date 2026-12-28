import { test, expect, type Page } from '@playwright/test'

type CollapseMotionCall = {
  target: 'reveal' | 'comments' | 'shell' | 'form' | 'other'
  values: Record<string, unknown>
  options: { duration?: number; ease?: number[] }
}

declare global {
  interface Window {
    __commentMotionCalls: CollapseMotionCall[]
  }
}

async function installMotionProbe(page: Page) {
  await page.addInitScript(() => {
    window.__commentMotionCalls = []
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
                values: Record<string, unknown>,
                options: { duration?: number; ease?: number[] },
              ) => unknown
            }
          }
        ).Motion
        const original = motion.animate
        motion.animate = (node, values, options) => {
          if (node instanceof HTMLElement) {
            const target = node.classList.contains('comments-reveal')
              ? 'reveal'
              : node.classList.contains('comments')
                ? 'comments'
                : node.classList.contains('comment-composer-shell')
                  ? 'shell'
                  : node.classList.contains('comment-form')
                    ? 'form'
                    : 'other'
            if (target !== 'other') {
              window.__commentMotionCalls.push({ target, values, options })
            }
          }
          return original(node, values, options)
        }
      },
      true,
    )
  })
}

async function resetMotionProbe(page: Page) {
  await page.evaluate(() => {
    window.__commentMotionCalls.length = 0
  })
}

async function login(page: Page) {
  await page.goto('/#/login')
  await page.getByLabel('登录账号', { exact: true }).fill('user1')
  await page.getByLabel('密码', { exact: true }).fill('pass1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible()
}

async function createPost(page: Page, content: string) {
  const response = await page.request.post('/api/posts', {
    data: { content, images: [], publicText: true, publicImages: false },
  })
  expect(response.ok()).toBe(true)
  return (await response.json()) as { id: number }
}

async function createComment(page: Page, postId: number, content: string) {
  const response = await page.request.post(`/api/posts/${postId}/comments`, {
    data: { content },
  })
  expect(response.ok()).toBe(true)
  return (await response.json()) as { id: number; content: string }
}

async function waitCommentSettled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const reveal = document.querySelector<HTMLElement>('.comments-reveal')
        const comments = document.querySelector<HTMLElement>('.comments')
        const shell = document.querySelector<HTMLElement>('.comment-composer-shell')
        const form = document.querySelector<HTMLElement>('.comment-form')
        return {
          revealHeight: reveal?.style.height || '',
          revealOverflow: reveal?.style.overflow || '',
          commentsTransform: comments?.style.transform || '',
          commentsOpacity: comments?.style.opacity || '',
          shellHeight: shell?.style.height || '',
          shellOverflow: shell?.style.overflow || '',
          formTransform: form?.style.transform || '',
          formOpacity: form?.style.opacity || '',
        }
      }),
    )
    .toEqual({
      revealHeight: '',
      revealOverflow: '',
      commentsTransform: '',
      commentsOpacity: '',
      shellHeight: '',
      shellOverflow: '',
      formTransform: '',
      formOpacity: '',
    })
}

test.beforeEach(async ({ page }) => {
  await installMotionProbe(page)
  await login(page)
})

test('零评论动态点击写评论平滑展开整块评论槽、释放高度支持多行增高并平滑收起', async ({ page }) => {
  const { id: postId } = await createPost(page, '零评论展开动画验证动态')
  await page.goto(`/#/post/${postId}`)
  const trigger = page.locator('.post-comment-trigger')
  await expect(trigger).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  await resetMotionProbe(page)
  await trigger.click()

  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(trigger).toHaveClass(/is-expanded/)

  const openCalls = await page.evaluate(() => window.__commentMotionCalls)
  expect(openCalls.some((call) => call.target === 'reveal' && Array.isArray(call.values.height))).toBe(true)
  expect(openCalls.some((call) => call.target === 'comments' && Array.isArray(call.values.opacity))).toBe(
    true,
  )
  expect(openCalls.some((call) => call.target === 'comments' && Array.isArray(call.values.transform))).toBe(
    true,
  )

  await waitCommentSettled(page)

  // 展开完成后高度与 overflow 已释放，多行输入可正常增高且不被裁切
  const baseline = await input.evaluate((node: HTMLTextAreaElement) => node.getBoundingClientRect().height)
  await input.fill('第一行\n第二行\n第三行\n第四行\n第五行')
  await expect
    .poll(() => input.evaluate((node: HTMLTextAreaElement) => node.getBoundingClientRect().height))
    .toBeGreaterThan(baseline)

  // 有草稿时再次点击写评论不丢失内容，仍保持展开与聚焦
  await trigger.click()
  await expect(input).toHaveValue('第一行\n第二行\n第三行\n第四行\n第五行')
  await expect(input).toBeFocused()

  // 清空后再次点击写评论触发平滑收起并卸载
  await input.fill('')
  await resetMotionProbe(page)
  await trigger.click()
  await expect(input).toHaveCount(0)
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')

  const closeCalls = await page.evaluate(() => window.__commentMotionCalls)
  expect(
    closeCalls.some(
      (call) =>
        call.target === 'reveal' && Array.isArray(call.values.height) && call.values.height.at(-1) === '0px',
    ),
  ).toBe(true)

  const collapsed = await page.evaluate(() => {
    const reveal = document.querySelector<HTMLElement>('.comments-reveal')
    const comments = document.querySelector<HTMLElement>('.comments')
    return {
      revealHeight: reveal?.getBoundingClientRect().height ?? -1,
      revealInlineHeight: reveal?.style.height ?? '',
      commentsDisplay: comments ? getComputedStyle(comments).display : '',
    }
  })
  expect(collapsed).toEqual({
    revealHeight: 0,
    revealInlineHeight: '',
    commentsDisplay: 'none',
  })
})

test('已有评论动态仅平滑展开评论表单容器且不影响已有评论展示', async ({ page }) => {
  const { id: postId } = await createPost(page, '已有评论展开动画验证动态')
  await createComment(page, postId, '第一条已有评论')
  await page.goto(`/#/post/${postId}`)
  await expect(page.locator('.comment-text')).toHaveText('第一条已有评论')

  const trigger = page.locator('.post-comment-trigger')
  await resetMotionProbe(page)
  await trigger.click()

  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()

  const openCalls = await page.evaluate(() => window.__commentMotionCalls)
  expect(openCalls.some((call) => call.target === 'shell' && Array.isArray(call.values.height))).toBe(true)
  expect(openCalls.some((call) => call.target === 'form' && Array.isArray(call.values.opacity))).toBe(true)
  expect(openCalls.some((call) => call.target === 'reveal')).toBe(false)

  await waitCommentSettled(page)
  await expect(page.locator('.comment-text')).toHaveText('第一条已有评论')

  await resetMotionProbe(page)
  await page.getByRole('button', { name: '收起评论框', exact: true }).click()
  await expect(input).toHaveCount(0)
  const closeCalls = await page.evaluate(() => window.__commentMotionCalls)
  expect(
    closeCalls.some(
      (call) =>
        call.target === 'shell' && Array.isArray(call.values.height) && call.values.height.at(-1) === '0px',
    ),
  ).toBe(true)
})

test('展开/收起中途连续点击打断可无缝反向衔接且可正常提交首条评论', async ({ page }) => {
  const { id: postId } = await createPost(page, '连续打断与首条提交验证动态')
  await page.goto(`/#/post/${postId}`)
  const trigger = page.locator('.post-comment-trigger')
  await expect(trigger).toBeVisible()

  // 快速连续触发：展开 → 中途收起 → 中途重新展开
  await trigger.click()
  await page.waitForTimeout(80)
  await trigger.click()
  await page.waitForTimeout(60)
  await trigger.click()

  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await waitCommentSettled(page)

  // 零评论动态提交首条评论：评论区立即解锁并完整显示新评论
  await input.fill('打断后发送的首条评论')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(input).toHaveCount(0)
  await expect(page.locator('.comment-text')).toHaveText('打断后发送的首条评论')
  await waitCommentSettled(page)
})

test('移动端视口写评论按钮保持 44px 触控命中区且无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { id: postId } = await createPost(page, '移动端写评论动画验证')
  await page.goto(`/#/post/${postId}`)
  const trigger = page.locator('.post-comment-trigger')
  await expect(trigger).toBeVisible()
  const box = await trigger.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.height).toBeGreaterThanOrEqual(44)

  await trigger.click()
  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  await waitCommentSettled(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('prefers-reduced-motion: reduce 立即展开与收起且不调用折叠动画', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { id: postId } = await createPost(page, '减少动态验证')
  await page.goto(`/#/post/${postId}`)
  const trigger = page.locator('.post-comment-trigger')
  await expect(trigger).toBeVisible()

  await resetMotionProbe(page)
  await trigger.click()
  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()
  expect(await page.evaluate(() => window.__commentMotionCalls)).toEqual([])
  await waitCommentSettled(page)

  await trigger.click()
  await expect(input).toHaveCount(0)
  expect(await page.evaluate(() => window.__commentMotionCalls)).toEqual([])
})
