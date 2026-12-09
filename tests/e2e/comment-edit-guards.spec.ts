import { test, expect, type Locator, type Page } from '@playwright/test'

// 审查退回来的四个行为缺口：保存会话隔离、PUT 结果立即落地、整页单一编辑对象、
// 表单内连续 Escape、宽度变化后重新折行。断言只看用户可见结果，不耦合类名之外的实现细节。

type SavedComment = {
  id: number
  content: string
  created_at: string
  updated_at?: string | null
  reply_to: number | null
}
type Thread = { postId: number; root: SavedComment; reply: SavedComment }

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

async function createComment(page: Page, postId: number, content: string, replyToId?: number) {
  const response = await page.request.post(`/api/posts/${postId}/comments`, {
    data: { content, replyToId },
  })
  expect(response.ok()).toBe(true)
  return (await response.json()) as SavedComment
}

async function createThread(page: Page, replyContent = '原回复第一行\n原回复第二行'): Promise<Thread> {
  const { id: postId } = await createPost(page, '编辑会话验收动态')
  const root = await createComment(page, postId, '原根评论内容')
  const reply = await createComment(page, postId, replyContent, root.id)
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

async function expectBody(row: Locator, content: string) {
  const body = row.locator('.comment-text')
  await expect(body).toBeVisible()
  await expect.poll(() => body.textContent()).toBe(content)
}

async function nextPaint(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
}

function commentUrl(postId: number, commentId?: number) {
  return `/api/posts/${postId}/comments${commentId === undefined ? '' : `/${commentId}`}`
}

function waitForWrite(page: Page, postId: number, method: 'POST' | 'PUT', commentId?: number) {
  const path = commentUrl(postId, commentId)
  return page.waitForResponse(
    (response) => new URL(response.url()).pathname === path && response.request().method() === method,
  )
}

async function geometry(input: Locator) {
  return input.evaluate((node: HTMLTextAreaElement) => ({
    height: Math.round(node.getBoundingClientRect().height),
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
  }))
}

test.beforeEach(async ({ page }) => {
  await login(page)
})

// 保存 A 的请求还没回来时切到 B：迟到的结果只能结束 A 自己的会话。
test('审查 P1 保存 A 后切到 B，A 的 PUT 成功不得销毁 B 的草稿', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const endpoint = `**${commentUrl(thread.postId, thread.root.id)}`
  await page.route(endpoint, async (route) => {
    expect(route.request().method()).toBe('PUT')
    await gate
    await route.continue()
  })
  try {
    const first = commentRow(page, thread.root.id)
    const draftA = await openEditor(first)
    await draftA.fill('A 的新内容')
    const answered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await first.getByRole('button', { name: '保存', exact: true }).click()
    await expect(first.getByRole('button', { name: '保存', exact: true })).toBeDisabled()

    // 请求还在路上就切到另一条评论继续输入
    const second = commentRow(page, thread.reply.id)
    const draftB = await openEditor(second)
    await draftB.fill('B 尚未保存的草稿')
    release()
    expect((await answered).status()).toBe(200)

    // B 的编辑框、草稿与可用状态都要保住
    await expect(draftB).toBeVisible()
    await expect(draftB).toHaveValue('B 尚未保存的草稿')
    await expect(second.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await expect(page.locator('.comment').getByRole('textbox')).toHaveCount(1)
    await expect(page.getByRole('alert')).toHaveCount(0)

    // A 的保存结果仍然生效
    await second.getByRole('button', { name: '取消', exact: true }).click()
    await expectBody(first, 'A 的新内容')
    await expect(first.locator('time')).toContainText('已编辑')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})

test('审查 P1 保存 A 失败后切到 B，不把 A 的错误显示在 B 旁', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**${commentUrl(thread.postId, thread.root.id)}`, async (route) => {
    expect(route.request().method()).toBe('PUT')
    await gate
    await route.fulfill({ status: 500, json: { error: 'A 保存失败' } })
  })
  try {
    const first = commentRow(page, thread.root.id)
    const draftA = await openEditor(first)
    await draftA.fill('A 的新内容')
    const answered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await first.getByRole('button', { name: '保存', exact: true }).click()

    const second = commentRow(page, thread.reply.id)
    const draftB = await openEditor(second)
    await draftB.fill('B 尚未保存的草稿')
    release()
    expect((await answered).status()).toBe(500)

    // 错误属于已经切走的那次编辑，不能贴到 B 上
    await expect(draftB).toHaveValue('B 尚未保存的草稿')
    await expect(page.getByRole('alert')).toHaveCount(0)

    // 回到 A 重新编辑时，A 的原文仍在（失败没有落库）
    await second.getByRole('button', { name: '取消', exact: true }).click()
    await expectBody(first, thread.root.content)
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})

// 成功响应本身就是最终结果，不应当等列表刷新才算数。
test('审查 P2 保存成功立即更新正文与「已编辑」，后台刷新失败也不回退', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  let failLoads = false
  await page.route(`**${commentUrl(thread.postId)}`, async (route) => {
    if (route.request().method() === 'GET' && failLoads) {
      await route.fulfill({ status: 503, json: { error: '测试刷新失败' } })
      return
    }
    await route.continue()
  })
  try {
    const row = commentRow(page, thread.reply.id)
    const input = await openEditor(row)
    const content = '保存后立刻生效\n第二行'
    await input.fill(content)
    failLoads = true
    const answered = waitForWrite(page, thread.postId, 'PUT', thread.reply.id)
    await row.getByRole('button', { name: '保存', exact: true }).click()
    expect((await answered).status()).toBe(200)

    await expect(row.getByRole('textbox')).toHaveCount(0)
    await expectBody(row, content)
    await expect(row.locator('time')).toContainText('已编辑')

    // 再次编辑要预填新内容，而不是旧稿
    const reopened = await openEditor(row)
    await expect(reopened).toHaveValue(content)
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
  }
})

test('审查 P2 编辑父评论后子回复的引用立即更新，不等刷新', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  let failLoads = false
  await page.route(`**${commentUrl(thread.postId)}`, async (route) => {
    if (route.request().method() === 'GET' && failLoads) {
      await route.fulfill({ status: 503, json: { error: '测试刷新失败' } })
      return
    }
    await route.continue()
  })
  try {
    const first = commentRow(page, thread.root.id)
    const input = await openEditor(first)
    await input.fill('更新后的父评论')
    failLoads = true
    const answered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await first.getByRole('button', { name: '保存', exact: true }).click()
    expect((await answered).status()).toBe(200)
    await expect(
      commentRow(page, thread.reply.id).getByRole('button', { name: '更新后的父评论', exact: true }),
    ).toBeVisible()
  } finally {
    await page.unrouteAll({ behavior: 'wait' })
  }
})

// 时间轴上每篇动态各有一个评论区，编辑对象必须按页面协调，同时只能有一个编辑框。
test('审查 P2 时间轴两篇动态的评论不会同时展开编辑框', async ({ page }) => {
  const postA = await createPost(page, '时间轴上的第一篇动态')
  const commentA = await createComment(page, postA.id, '第一篇动态下的评论')
  const postB = await createPost(page, '时间轴上的第二篇动态')
  const commentB = await createComment(page, postB.id, '第二篇动态下的评论')

  // 登录后已经停在 /#/，goto 同一地址不会重新取列表；显式 reload 才能看到刚建的动态。
  await page.goto('/#/')
  await page.reload()
  const rowA = commentRow(page, commentA.id)
  const rowB = commentRow(page, commentB.id)
  await rowA.scrollIntoViewIfNeeded()
  await openEditor(rowA)
  await expect(page.locator('.comment').getByRole('textbox')).toHaveCount(1)

  await rowB.scrollIntoViewIfNeeded()
  await openEditor(rowB)
  await expect(page.locator('.comment').getByRole('textbox')).toHaveCount(1)
  await expect(rowA.getByRole('textbox')).toHaveCount(0)
  await expectBody(rowA, commentA.content)
  await expect(rowB.getByRole('textbox')).toHaveValue(commentB.content)
})

// 表情面板吃掉第一次 Escape，第二次 Escape 的焦点在表情按钮上，仍必须能取消编辑。
for (const mode of ['编辑', '发表评论'] as const) {
  test(`审查 P2 ${mode}框内连续两次 Escape 依次收起面板并取消`, async ({ page }) => {
    const thread = await createThread(page)
    await showThread(page, thread)
    let input: Locator
    if (mode === '编辑') input = await openEditor(commentRow(page, thread.reply.id))
    else {
      await page.getByRole('button', { name: '更多操作' }).click()
      await page.getByRole('button', { name: '评论', exact: true }).click()
      input = page.getByLabel('评论内容', { exact: true })
      await expect(input).toBeVisible()
    }
    await input.fill('Escape 序列草稿')
    const emojiButton = page.getByRole('button', { name: '选择表情', exact: true })
    await emojiButton.click()
    const panel = page.getByRole('dialog', { name: '选择表情', exact: true })
    await expect(panel).toBeVisible()

    // 第一次 Escape 只收面板，焦点回到表情按钮
    await page.keyboard.press('Escape')
    await expect(panel).not.toBeVisible()
    await expect(input).toBeVisible()
    await expect(input).toHaveValue('Escape 序列草稿')
    await expect(emojiButton).toBeFocused()

    // 第二次 Escape 不再经过 textarea：必须由表单处理，直接取消
    await page.keyboard.press('Escape')
    await expect(input).toHaveCount(0)
    await expectBody(commentRow(page, thread.reply.id), thread.reply.content)
  })
}

// 可用宽度变化会重新折行：旧的像素高度必须重算，多余高度也要回收。
test('审查 P2 视口宽度变化后编辑框重新适配高度', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const thread = await createThread(page)
  await showThread(page, thread)
  const input = await openEditor(commentRow(page, thread.reply.id))
  await input.fill('一段足够长的中文内容用来验证不同宽度下的折行与高度适配。'.repeat(4))
  await nextPaint(page)
  const wide = await geometry(input)
  expect(wide.scrollWidth).toBeLessThanOrEqual(wide.clientWidth + 1)
  // 宽屏下内容装得下：不应需要框内滚动
  expect(wide.scrollHeight).toBeLessThanOrEqual(wide.clientHeight + 1)

  await page.setViewportSize({ width: 320, height: 720 })
  await expect.poll(async () => (await geometry(input)).height).toBeGreaterThan(wide.height)
  const narrow = await geometry(input)
  expect(narrow.height).toBeLessThanOrEqual(162)
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth + 1)
  // 变窄后仍按新宽度适配：沿用旧高度会立刻出现框内滚动
  if (narrow.height < 160) expect(narrow.scrollHeight).toBeLessThanOrEqual(narrow.clientHeight + 1)

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(async () => (await geometry(input)).height).toBeLessThan(narrow.height)
  const back = await geometry(input)
  expect(Math.abs(back.height - wide.height)).toBeLessThanOrEqual(2)
})

// 同一条评论重开后再次保存：较早那次请求不能把后一次已确认的内容改回去。
test('审查 P1 同一条评论的较早保存不能覆盖后一次已确认的保存', async ({ page }) => {
  const thread = await createThread(page)
  await showThread(page, thread)
  const order: string[] = []
  let firstReleased = false
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**${commentUrl(thread.postId, thread.root.id)}`, async (route) => {
    expect(route.request().method()).toBe('PUT')
    const { content } = route.request().postDataJSON() as { content: string }
    order.push(content)
    if (content === '第一版') {
      await gate
      firstReleased = true
      await route.continue()
      return
    }
    // 串行化：同一评论的后一次保存在前一次落地之前不允许发出。
    expect(firstReleased).toBe(true)
    await route.continue()
  })
  try {
    const row = commentRow(page, thread.root.id)
    const first = await openEditor(row)
    await first.fill('第一版')
    const firstAnswered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await row.getByRole('button', { name: '保存', exact: true }).click()
    await expect(row.getByRole('button', { name: '保存', exact: true })).toBeDisabled()

    // 第一个请求还没到服务端就取消，然后重新编辑同一条评论
    await row.getByRole('button', { name: '取消', exact: true }).click()
    const second = await openEditor(row)
    await second.fill('第二版')
    await row.getByRole('button', { name: '保存', exact: true }).click()
    await nextPaint(page)
    expect(order).toEqual(['第一版'])

    release()
    expect((await firstAnswered).status()).toBe(200)
    await expect.poll(() => order.length).toBe(2)
    expect(order).toEqual(['第一版', '第二版'])
    await expect(row.getByRole('textbox')).toHaveCount(0)
    await expectBody(row, '第二版')
    await expect(row.locator('time')).toContainText('已编辑')

    // 刷新后仍然是最后一次确认的正文
    await page.reload()
    await expectBody(commentRow(page, thread.root.id), '第二版')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})

// 带 ?comment=A 的通知地址：首次定位要生效，但之后的本地更新与后台刷新不能抢走输入焦点。
test('审查 P2 通知地址进入后，后台刷新不再抢走正在输入的焦点', async ({ page }) => {
  const thread = await createThread(page)
  await page.goto(`/#/post/${thread.postId}?comment=${thread.root.id}`)
  const rootRow = commentRow(page, thread.root.id)
  await expect(rootRow.locator('.comment-text')).toHaveText(thread.root.content)
  // 首次跳转仍然把焦点送到通知指向的那条评论
  await expect(rootRow).toBeFocused()

  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**${commentUrl(thread.postId, thread.root.id)}`, async (route) => {
    expect(route.request().method()).toBe('PUT')
    await gate
    await route.continue()
  })
  try {
    // A 的保存在途时切到 B 并开始输入
    const rootDraft = await openEditor(rootRow)
    await rootDraft.fill('A 的新内容')
    const answered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await rootRow.getByRole('button', { name: '保存', exact: true }).click()

    const replyRow = commentRow(page, thread.reply.id)
    const replyDraft = await openEditor(replyRow)
    await replyDraft.fill('B 尚在输入')
    await expect(replyDraft).toBeFocused()

    release()
    expect((await answered).status()).toBe(200)
    await expectBody(rootRow, 'A 的新内容')

    // 焦点必须还在 B 上，继续打字与键盘保存都作用于 B
    await expect(replyDraft).toBeFocused()
    await expect(replyDraft).toHaveValue('B 尚在输入')
    await page.keyboard.type('继续')
    await expect(replyDraft).toHaveValue('B 尚在输入继续')
    await expect(replyRow.getByRole('textbox')).toHaveCount(1)
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})

// 时间轴的在途保存 + 进入详情页再保存同一条评论：详情页会重挂载评论区，
// 写入队列必须跨路由保持，否则两笔 PUT 并发、先发的后落库，把第二版改回第一版。
test('审查 P1 时间轴的慢保存与详情页的保存对同一条评论仍然串行', async ({ page }) => {
  const thread = await createThread(page)
  const order: string[] = []
  let firstReleased = false
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**${commentUrl(thread.postId, thread.root.id)}`, async (route) => {
    expect(route.request().method()).toBe('PUT')
    const { content } = route.request().postDataJSON() as { content: string }
    order.push(content)
    if (content === '时间轴第一版') {
      await gate
      firstReleased = true
      await route.continue()
      return
    }
    // 详情页这一笔必须等时间轴那笔结束：首发的请求还没回来就再发一次就是缺陷本身。
    expect(firstReleased).toBe(true)
    await route.continue()
  })
  try {
    // 1. 时间轴上直接编辑这条评论（评论区在动态卡片里常驻渲染）
    // 动态是接口建的，只有重新加载时间轴才会出现在列表里。
    await page.goto('/#/')
    await page.reload()
    const card = page.locator('article.post').filter({ has: page.locator(`#comment-${thread.root.id}`) })
    await expect(commentRow(page, thread.root.id).locator('.comment-text')).toHaveText(thread.root.content)
    const timelineRow = commentRow(page, thread.root.id)
    const firstDraft = await openEditor(timelineRow)
    await firstDraft.fill('时间轴第一版')
    const firstAnswered = waitForWrite(page, thread.postId, 'PUT', thread.root.id)
    await timelineRow.getByRole('button', { name: '保存', exact: true }).click()
    await expect(timelineRow.getByRole('button', { name: '保存', exact: true })).toBeDisabled()

    // 2. 请求还在路上时从动态的时间链接进入详情页
    await card.locator('a.post-time').click()
    await expect(page).toHaveURL(new RegExp(`#/post/${thread.postId}$`))
    const detailRow = commentRow(page, thread.root.id)
    await expect(detailRow.locator('.comment-text')).toHaveText(thread.root.content)
    const secondDraft = await openEditor(detailRow)
    await secondDraft.fill('详情第二版')
    await detailRow.getByRole('button', { name: '保存', exact: true }).click()
    await nextPaint(page)
    expect(order).toEqual(['时间轴第一版'])

    // 3. 放行旧请求，两笔都结束
    release()
    expect((await firstAnswered).status()).toBe(200)
    await expect.poll(() => order.length).toBe(2)
    expect(order).toEqual(['时间轴第一版', '详情第二版'])
    await expectBody(detailRow, '详情第二版')

    // 4. 数据库（GET）与重新进入页面都是第二版
    const listed = (await (await page.request.get(commentUrl(thread.postId))).json()) as {
      comments: SavedComment[]
    }
    expect(listed.comments.find((item) => item.id === thread.root.id)?.content).toBe('详情第二版')
    await page.reload()
    await expectBody(commentRow(page, thread.root.id), '详情第二版')
    await page.goto('/#/')
    await expectBody(commentRow(page, thread.root.id), '详情第二版')
  } finally {
    release()
    await page.unrouteAll({ behavior: 'wait' })
  }
})
