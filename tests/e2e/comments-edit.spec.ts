import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'

type SavedComment = {
  id: number
  content: string
  created_at: string
  updated_at?: string | null
  user_id: number
  author: string
  reply_to: number | null
  canEdit?: boolean
}
type Thread = { postId: number; root: SavedComment; reply: SavedComment }
type InputMode = '发表评论' | '回复' | '编辑'
const modes: InputMode[] = ['发表评论', '回复', '编辑']
const viewports = [1280, 390, 320]

async function login(page: Page) {
  await page.goto('/#/login')
  await page.getByLabel('登录账号', { exact: true }).fill('user1')
  await page.getByLabel('密码', { exact: true }).fill('pass1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible()
}

async function createComment(
  request: APIRequestContext,
  postId: number,
  content: string,
  replyToId?: number,
) {
  const response = await request.post(`/api/posts/${postId}/comments`, { data: { content, replyToId } })
  expect(response.ok()).toBe(true)
  return (await response.json()) as SavedComment
}

async function createThread(page: Page, replyContent = '原回复第一行\n原回复第二行'): Promise<Thread> {
  const response = await page.request.post('/api/posts', {
    data: { content: '评论交互验收动态', images: [], publicText: true, publicImages: false },
  })
  expect(response.ok()).toBe(true)
  const { id: postId } = (await response.json()) as { id: number }
  const root = await createComment(page.request, postId, '原根评论内容')
  const reply = await createComment(page.request, postId, replyContent, root.id)
  return { postId, root, reply }
}

function commentRow(page: Page, id: number) {
  return page.locator(`#comment-${id}`)
}

async function showThread(page: Page, thread: Thread) {
  await page.goto(`/#/post/${thread.postId}`)
  await expect(commentRow(page, thread.reply.id).locator('.comment-text')).toHaveText(thread.reply.content)
}

async function openEditor(row: Locator) {
  const edit = row.getByRole('button', { name: '编辑', exact: true })
  await expect(edit).toBeVisible()
  await edit.click()
  const input = row.getByRole('textbox')
  await expect(input).toBeVisible()
  return input
}

async function openInput(page: Page, thread: Thread, mode: InputMode) {
  if (mode === '编辑') return openEditor(commentRow(page, thread.reply.id))
  if (mode === '回复') {
    await commentRow(page, thread.root.id).getByRole('button', { name: '回复', exact: true }).click()
  } else {
    await page.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('button', { name: '评论', exact: true }).click()
  }
  const input = page.getByLabel('评论内容', { exact: true })
  await expect(input).toBeVisible()
  return input
}

function observeWrites(page: Page, postId: number) {
  const writes: { method: string; path: string; body: { content: string; replyToId?: number } }[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith(`/api/posts/${postId}/comments`) && ['POST', 'PUT'].includes(request.method())) {
      writes.push({ method: request.method(), path, body: request.postDataJSON() })
    }
  })
  return writes
}

// 等待输入事件后的浏览器绘制，不用固定延时判断是否错误提交或读取旧尺寸。
async function nextPaint(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
}

function waitForWrite(page: Page, postId: number, method: 'POST' | 'PUT', commentId?: number) {
  const path = `/api/posts/${postId}/comments${commentId === undefined ? '' : `/${commentId}`}`
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === path && response.request().method() === method,
  )
}

async function expectBody(row: Locator, content: string) {
  const body = row.locator('.comment-text')
  await expect(body).toBeVisible()
  // toHaveText 会折叠空白；这里核对原始文本以保留换行约束。
  await expect.poll(() => body.textContent()).toBe(content)
}

async function expectEditedTime(page: Page, row: Locator, created: string, updated: string) {
  const time = row.locator('time')
  await expect(time).toContainText(' · 已编辑')
  const [createdLabel, updatedLabel] = await page.evaluate(
    (values) => values.map((value) => new Date(value.replace(' ', 'T') + 'Z').toLocaleString('zh-CN')),
    [created, updated],
  )
  await expect(time).toHaveAttribute('datetime', new Date(created.replace(' ', 'T') + 'Z').toISOString())
  const title = await time.getAttribute('title')
  expect(title).toContain(createdLabel)
  expect(title).toContain(updatedLabel)
  // 同一秒创建和编辑也应展示两项时间，不能只保留一个未编辑的 title。
  if (createdLabel === updatedLabel) expect(title!.split(createdLabel).length - 1).toBeGreaterThanOrEqual(2)
}

async function inputGeometry(input: Locator) {
  return input.evaluate((node: HTMLTextAreaElement) => ({
    tag: node.tagName,
    height: node.getBoundingClientRect().height,
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  }))
}

async function expectCappedInput(input: Locator) {
  await expect.poll(async () => (await inputGeometry(input)).height).toBeGreaterThanOrEqual(158)
  const size = await inputGeometry(input)
  expect(size.height).toBeLessThanOrEqual(162)
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1)
  expect(size.scrollHeight).toBeGreaterThan(size.clientHeight)
  expect(
    await input.evaluate((node: HTMLTextAreaElement) => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop
    }),
  ).toBeGreaterThan(0)
}

async function expectNoHorizontalOverflow(element: Locator) {
  await expect(element).toBeVisible()
  expect(await element.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
}

test.beforeEach(async ({ page }) => {
  await login(page)
})

for (const width of [1280, 390]) {
  test(`评论编辑期间保留展开列表与草稿（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const thread = await createThread(page)
    await createComment(page.request, thread.postId, '较新的第三条评论')
    await createComment(page.request, thread.postId, '最新的第四条评论')
    await page.goto('/#/')
    await page.reload()
    const comments = page.locator('article.post').first().locator('.comments')
    const toggle = comments.locator('.comments-toggle')
    await toggle.click()
    const row = commentRow(page, thread.root.id)
    const input = await openEditor(row)
    await input.fill('展开列表中的未保存草稿')
    await expect(toggle).toBeDisabled()
    await toggle.evaluate((node: HTMLButtonElement) => node.click())
    await expect(input).toHaveValue('展开列表中的未保存草稿')
    await row.getByRole('button', { name: '取消', exact: true }).click()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(row).toHaveCount(0)
    await toggle.click()
    const reopened = await openEditor(row)
    await reopened.fill('保存后的评论内容')
    await row.getByRole('button', { name: '保存', exact: true }).click()
    await expectBody(row, '保存后的评论内容')
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(row).toHaveCount(0)
    await toggle.click()
    await expectBody(row, '保存后的评论内容')
  })
}

for (const kind of ['根评论', '回复'] as const) {
  test(`EX-11 作者的 24 小时内${kind}显示编辑入口`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    const target = kind === '根评论' ? thread.root : thread.reply
    await expect(commentRow(page, target.id).getByRole('button', { name: '编辑', exact: true })).toBeVisible()
  })
}

test('EX-11 非作者、过期作者和服务端拒绝编辑的评论均隐藏入口', async ({ page, browser }) => {
  const thread = await createThread(page)
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin })
  let otherComment: SavedComment
  try {
    const response = await other.request.post('/api/login', {
      data: { username: 'user2', password: 'pass2' },
    })
    expect(response.ok()).toBe(true)
    otherComment = await createComment(other.request, thread.postId, '其他作者的评论')
  } finally {
    await other.close()
  }
  const expiredAt = new Date(Date.now() - 25 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
  // 此用例只核查前端遵守服务端标志；真实权限与 24 小时判定由 EX-6/EX-7 接口测试负责。
  await page.route(`**/api/posts/${thread.postId}/comments`, async (route) => {
    expect(route.request().method()).toBe('GET')
    await route.fulfill({
      json: {
        comments: [
          { ...thread.root, updated_at: null, canEdit: false },
          { ...thread.reply, created_at: expiredAt, updated_at: null, canEdit: false },
          { ...otherComment, updated_at: null, canEdit: false },
        ],
      },
    })
  })
  await showThread(page, thread)
  for (const target of [thread.root, thread.reply, otherComment]) {
    const row = commentRow(page, target.id)
    await expect(row.getByRole('button', { name: '回复', exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
  }
})

test('EX-11 客户端时间偏移不会覆盖服务端 canEdit 标志', async ({ page }) => {
  const thread = await createThread(page)
  await page.route(`**/api/posts/${thread.postId}/comments`, (route) =>
    route.fulfill({
      json: {
        comments: [
          { ...thread.root, updated_at: null, canEdit: true },
          { ...thread.reply, updated_at: null, canEdit: false },
        ],
      },
    }),
  )
  await page.clock.setFixedTime(new Date(Date.now() + 25 * 3600000))
  await showThread(page, thread)
  await expect(
    commentRow(page, thread.root.id).getByRole('button', { name: '编辑', exact: true }),
  ).toBeVisible()
  await expect(
    commentRow(page, thread.reply.id).getByRole('button', { name: '编辑', exact: true }),
  ).toHaveCount(0)
})

test('EX-11 访客可读公开评论但没有任何编辑入口', async ({ page, context }) => {
  const thread = await createThread(page)
  await context.clearCookies()
  // 清理 Cookie 后刷新 Site 上下文；只切换 hash 会沿用原页面的登录状态。
  await page.reload()
  await showThread(page, thread)
  await expect(page.getByRole('button', { name: '账号菜单' })).toHaveCount(0)
  for (const target of [thread.root, thread.reply]) {
    const row = commentRow(page, target.id)
    await expectBody(row, target.content)
    await expect(row.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
  }
})

for (const kind of ['根评论', '回复'] as const) {
  test(`EX-12 ${kind}就地预填聚焦、保存多行与时间 title，刷新后持久化`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    const target = kind === '根评论' ? thread.root : thread.reply
    const row = commentRow(page, target.id)
    await expect(row.locator('time')).not.toContainText('已编辑')
    const input = await openEditor(row)
    expect((await inputGeometry(input)).tag).toBe('TEXTAREA')
    await expect(input).toHaveValue(target.content)
    await expect(input).toBeFocused()
    await expect(row.getByRole('button', { name: '选择表情', exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: '取消', exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: '保存', exact: true })).toBeVisible()
    await expect(row.locator('.comment-text')).not.toBeVisible()
    for (const name of ['回复', '编辑', '删除'])
      await expect(row.getByRole('button', { name, exact: true })).not.toBeVisible()
    await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(0)

    const content = `${kind}修改后的第一行\n第二行保留换行\n\n末段`
    await input.fill(content)
    const saved = waitForWrite(page, thread.postId, 'PUT', target.id)
    await row.getByRole('button', { name: '保存', exact: true }).click()
    const response = await saved
    expect(response.status()).toBe(200)
    expect(response.request().postDataJSON()).toEqual({ content })
    const result = (await response.json()) as { ok: boolean; comment: SavedComment }
    expect(result.ok).toBe(true)
    expect(result.comment).toMatchObject({ id: target.id, content, created_at: target.created_at })
    expect(result.comment.updated_at).toEqual(expect.any(String))
    await expect(row.getByRole('textbox')).toHaveCount(0)
    await expectBody(row, content)
    await expectEditedTime(page, row, target.created_at, result.comment.updated_at!)
    await page.reload()
    await expectBody(row, content)
    await expectEditedTime(page, row, target.created_at, result.comment.updated_at!)
    await expect(page.getByRole('region', { name: '评论', exact: true }).locator('.comment')).toHaveCount(2)
    if (kind === '根评论')
      await expect(
        commentRow(page, thread.reply.id).getByRole('button', { name: content, exact: true }),
      ).toBeVisible()
  })
}

for (const mode of modes) {
  test(`EX-13 ${mode}按 Enter 换行增高且不提交`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    const writes = observeWrites(page, thread.postId)
    const input = await openInput(page, thread, mode)
    await input.fill('第一行')
    const initial = await inputGeometry(input)
    expect(initial.tag).toBe('TEXTAREA')
    for (const line of ['第二行', '第三行', '第四行']) {
      await input.press('Enter')
      await input.pressSequentially(line)
    }
    await expect(input).toHaveValue('第一行\n第二行\n第三行\n第四行')
    await expect.poll(async () => (await inputGeometry(input)).height).toBeGreaterThan(initial.height)
    await nextPaint(page)
    expect(writes).toEqual([])
  })

  test(`EX-13 ${mode}在 IME 组合态按 Enter、Ctrl+Enter、Meta+Enter 均不提交`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    const writes = observeWrites(page, thread.postId)
    const input = await openInput(page, thread, mode)
    await input.fill('中文组合态草稿')
    await input.dispatchEvent('compositionstart', { data: '拼' })
    for (const modifier of ['none', 'Control', 'Meta']) {
      await test.step(`isComposing + ${modifier} Enter`, async () => {
        const key = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          isComposing: true,
          ctrlKey: modifier === 'Control',
          metaKey: modifier === 'Meta',
          bubbles: true,
          cancelable: true,
        }
        await input.dispatchEvent('keydown', key)
        await input.dispatchEvent('keyup', key)
        await nextPaint(page)
        await expect(input).toHaveValue('中文组合态草稿')
        expect(writes).toEqual([])
      })
    }
    await input.dispatchEvent('compositionend', { data: '拼' })
  })

  for (const modifier of ['Control', 'Meta']) {
    test(`EX-13 ${mode}非组合态按 ${modifier}+Enter 提交一次`, async ({ page }) => {
      const thread = await createThread(page)
      await showThread(page, thread)
      const writes = observeWrites(page, thread.postId)
      const input = await openInput(page, thread, mode)
      const content = `${mode}通过 ${modifier}+Enter 提交\n保留第二行`
      await input.fill(content)
      const responseReady = waitForWrite(
        page,
        thread.postId,
        mode === '编辑' ? 'PUT' : 'POST',
        mode === '编辑' ? thread.reply.id : undefined,
      )
      await input.press(`${modifier}+Enter`)
      const response = await responseReady
      expect(response.status()).toBe(200)
      const result = await response.json()
      const saved: SavedComment = mode === '编辑' ? result.comment : result
      await expectBody(commentRow(page, saved.id), content)
      await expect(input).toHaveCount(0)
      await nextPaint(page)
      expect(writes).toHaveLength(1)
      expect(writes[0].body.content).toBe(content)
      if (mode === '回复') expect(writes[0].body.replyToId).toBe(thread.root.id)
      if (mode === '发表评论') expect(writes[0].body.replyToId ?? null).toBeNull()
      if (mode === '编辑') expect(saved.id).toBe(thread.reply.id)
      await expectBody(commentRow(page, thread.root.id), thread.root.content)
      await expect(page.getByRole('region', { name: '评论', exact: true }).locator('.comment')).toHaveCount(
        mode === '编辑' ? 2 : 3,
      )
    })
  }

  test(`EX-13 ${mode}的 Escape 先关闭表情面板，再取消并丢弃草稿`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    const writes = observeWrites(page, thread.postId)
    const input = await openInput(page, thread, mode)
    await input.fill('Escape 应丢弃的未保存草稿')
    await page.getByRole('button', { name: '选择表情', exact: true }).click()
    const panel = page.getByRole('dialog', { name: '选择表情', exact: true })
    await expect(panel).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).not.toBeVisible()
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('Escape 应丢弃的未保存草稿')
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await expectBody(commentRow(page, thread.reply.id), thread.reply.content)
    const reopened = await openInput(page, thread, mode)
    await expect(reopened).toHaveValue(mode === '编辑' ? thread.reply.content : '')
    await nextPaint(page)
    expect(writes).toEqual([])
  })
}

test('EX-14 点击评论区外空白保留草稿，取消后恢复原文且不发 PUT', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  const writes = observeWrites(page, thread.postId)
  const input = await openInput(page, thread, '编辑')
  await input.fill('正在编辑的长文\n外部点击不能丢失')
  const blank = await page.locator('main').evaluate((node) => {
    const box = node.getBoundingClientRect()
    return { x: Math.max(1, box.left - 4), y: Math.min(innerHeight - 100, Math.max(150, box.top + 100)) }
  })
  // 使用主内容区域旁的空白坐标，避开导航、提交按钮和评论区。
  await page.mouse.click(blank.x, blank.y)
  await expect(input).toBeVisible()
  await expect(input).toHaveValue('正在编辑的长文\n外部点击不能丢失')
  await commentRow(page, thread.reply.id).getByRole('button', { name: '取消', exact: true }).click()
  await expect(input).toHaveCount(0)
  await expectBody(commentRow(page, thread.reply.id), thread.reply.content)
  const reopened = await openInput(page, thread, '编辑')
  await expect(reopened).toHaveValue(thread.reply.content)
  await nextPaint(page)
  expect(writes).toEqual([])
})

test('EX-14 切换编辑对象仅保留一个编辑框，保存不会串写前一条', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  const writes = observeWrites(page, thread.postId)
  const first = commentRow(page, thread.root.id)
  const second = commentRow(page, thread.reply.id)
  await (await openEditor(first)).fill('第一条未保存的草稿')
  await openEditor(second)
  await expect(first.getByRole('textbox')).toHaveCount(0)
  await expectBody(first, thread.root.content)
  await expect(second.getByRole('textbox')).toHaveValue(thread.reply.content)
  await expect(second.getByRole('textbox')).toBeFocused()
  await expect(page.locator('.comment').getByRole('textbox')).toHaveCount(1)
  await nextPaint(page)
  expect(writes).toEqual([])
  await second.getByRole('textbox').fill('仅第二条的新内容')
  const saved = waitForWrite(page, thread.postId, 'PUT', thread.reply.id)
  await second.getByRole('button', { name: '保存', exact: true }).click()
  expect((await saved).status()).toBe(200)
  await expectBody(second, '仅第二条的新内容')
  await expectBody(first, thread.root.content)
  expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
    { method: 'PUT', path: `/api/posts/${thread.postId}/comments/${thread.reply.id}` },
  ])
  await expect(await openEditor(first)).toHaveValue(thread.root.content)
})

test('EX-15 慢请求禁用保存、防连点及 Ctrl/Meta 重复提交，500 后保稿报错并可重试', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  const writes = observeWrites(page, thread.postId)
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let attempts = 0
  const endpoint = `**/api/posts/${thread.postId}/comments/${thread.reply.id}`
  await page.route(endpoint, async (route) => {
    expect(route.request().method()).toBe('PUT')
    attempts++
    if (attempts === 1) {
      await gate
      await route.fulfill({ status: 500, json: { error: '测试保存失败，请重试' } })
    } else await route.continue()
  })
  try {
    const row = commentRow(page, thread.reply.id)
    const input = await openInput(page, thread, '编辑')
    const content = '失败时仍要保留的长文\n第二行草稿'
    await input.fill(content)
    const save = row.getByRole('button', { name: '保存', exact: true })
    await save.click()
    await expect.poll(() => attempts).toBe(1)
    await expect(save).toBeDisabled()
    const box = await save.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2, { clickCount: 2 })
    await input.press('Control+Enter')
    await input.press('Meta+Enter')
    await nextPaint(page)
    expect(attempts).toBe(1)
    expect(writes).toHaveLength(1)
    release()
    await expect(page.getByRole('alert')).toContainText('测试保存失败，请重试')
    await expect(input).toBeVisible()
    await expect(input).toHaveValue(content)
    await expect(save).toBeEnabled()
    const saved = waitForWrite(page, thread.postId, 'PUT', thread.reply.id)
    await save.click()
    expect((await saved).status()).toBe(200)
    await expect(row.getByRole('textbox')).toHaveCount(0)
    await expectBody(row, content)
    expect(attempts).toBe(2)
    expect(writes).toHaveLength(2)
    expect(writes.map(({ body }) => body.content)).toEqual([content, content])
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})

// 以实际输入后的几何寻找折行边界，避免把特定字体或待实现的样式值写进用例。
async function fillBeforeEmojiWrap(page: Page, input: Locator) {
  const prefix = '表情增高第一行\n第二行\n'
  await input.fill(prefix)
  await nextPaint(page)
  const baseline = (await inputGeometry(input)).height
  let low = 0
  let high = 480 - prefix.length
  await input.fill(prefix + 'i'.repeat(high))
  await expect.poll(async () => (await inputGeometry(input)).height).toBeGreaterThan(baseline)
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    await input.fill(prefix + 'i'.repeat(middle))
    await nextPaint(page)
    if ((await inputGeometry(input)).height > baseline + 1) high = middle
    else low = middle
  }
  const content = prefix + 'i'.repeat(low)
  await input.fill(content)
  await nextPaint(page)
  await input.press('ArrowRight')
  return { content, height: (await inputGeometry(input)).height }
}

for (const width of viewports) {
  for (const mode of modes) {
    test(`EX-16 ${width}px ${mode}多行及长 URL 自动折行、160px 上限滚动、表情插入同步增高`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      const thread = await createThread(page, '短回复')
      await showThread(page, thread)
      const input = await openInput(page, thread, mode)
      await input.fill('短内容')
      await nextPaint(page)
      const initial = await inputGeometry(input)
      expect(initial.tag).toBe('TEXTAREA')
      const url = 'https://example.invalid/' + 'x'.repeat(120 - 'https://example.invalid/'.length)
      const mixed = [
        '第一行中文 English words',
        '第二行继续混合 long text',
        '第三行仍然保留换行',
        '第四行 long text',
        url,
      ].join('\n')
      await input.fill(mixed)
      await expect(input).toHaveValue(mixed)
      await expect.poll(async () => (await inputGeometry(input)).height).toBeGreaterThan(initial.height)
      await expectNoHorizontalOverflow(input)
      const long =
        Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 行中文 English`).join('\n') + '\n' + url
      await input.fill(long)
      await expect(input).toHaveValue(long)
      await expectCappedInput(input)

      const beforeEmoji = await fillBeforeEmojiWrap(page, input)
      await page.getByRole('button', { name: '选择表情', exact: true }).click()
      const panel = page.getByRole('dialog', { name: '选择表情', exact: true })
      await panel.getByRole('button', { name: '😀', exact: true }).click()
      await expect(panel).not.toBeVisible()
      await expect(input).toHaveValue(beforeEmoji.content + '😀')
      await expect.poll(async () => (await inputGeometry(input)).height).toBeGreaterThan(beforeEmoji.height)
      expect((await inputGeometry(input)).height).toBeLessThanOrEqual(162)
      await expectNoHorizontalOverflow(input)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    })
  }

  test(`EX-16 ${width}px 打开已有八行回复立即预填并适配 160px 滚动高度`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const content = Array.from({ length: 8 }, (_, index) => `已有回复第 ${index + 1} 行`).join('\n')
    const thread = await createThread(page, content)
    await showThread(page, thread)
    const input = await openInput(page, thread, '编辑')
    await expect(input).toHaveValue(content)
    await expect(input).toBeFocused()
    expect((await inputGeometry(input)).tag).toBe('TEXTAREA')
    // 不再 fill 或发送 input，验证打开时就完成了预填内容的尺寸适配。
    await expectCappedInput(input)
  })

  test(`EX-17 ${width}px 长文回复保留段落，正文与引用的连续 URL 折行且不撑破卡片`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const url = 'https://example.invalid/' + 'a'.repeat(150 - 'https://example.invalid/'.length)
    const content = `第一段独立一行\n第二段独立一行\n\n${url}\n最后一段`
    const thread = await createThread(page, content)
    const child = await createComment(page.request, thread.postId, '引用上方长文回复', thread.reply.id)
    await showThread(page, thread)
    const body = commentRow(page, thread.reply.id).locator('.comment-text')
    const quote = commentRow(page, child.id).getByRole('button', { name: content, exact: true })
    await expectBody(commentRow(page, thread.reply.id), content)
    await expect(quote).toBeVisible()
    // Range 的实际行框证明换行和长 URL 确实展开，不能用裁切/省略伪装成无溢出。
    const lines = await body.evaluate((node) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      const text = walker.nextNode()!
      const range = document.createRange()
      range.setStart(text, 0)
      range.setEnd(text, '第一段独立一行'.length)
      const first = range.getBoundingClientRect()
      range.setStart(text, '第一段独立一行\n'.length)
      range.setEnd(text, '第一段独立一行\n第二段独立一行'.length)
      return { first: first.top, second: range.getBoundingClientRect().top }
    })
    expect(lines.second).toBeGreaterThan(lines.first)
    for (const element of [body, quote]) {
      await expectNoHorizontalOverflow(element)
      const wrapped = await element.evaluate((node, value) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        let text: Node | null
        while ((text = walker.nextNode())) {
          const start = text.textContent!.indexOf(value)
          if (start < 0) continue
          const range = document.createRange()
          range.setStart(text, start)
          range.setEnd(text, start + value.length)
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size
        }
        return 0
      }, url)
      expect(wrapped).toBeGreaterThan(1)
    }
    await expectNoHorizontalOverflow(page.getByRole('article'))
    await expectNoHorizontalOverflow(page.getByRole('region', { name: '评论', exact: true }))
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  })
}
