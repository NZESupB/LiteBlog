// 回复编辑的接口与迁移回归；只使用 data/ 内的隔离数据库。
// 执行：node tests/comments-edit-regression.mjs
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createECDH, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { PROJECT_ROOT, setConfigForTests } from '../server/config.js'

mkdirSync(path.join(PROJECT_ROOT, 'data'), { recursive: true })
const dataDir = mkdtempSync(path.join(PROJECT_ROOT, 'data', 'comments-edit-regression-'))
setConfigForTests({
  server: { dataDir },
  security: { jwtSecret: randomBytes(32).toString('hex') },
  site: { privateMode: false },
  storage: { backend: 'local' },
})
const { initializeStorage, initializeDatabase, getDatabase, closeDatabase, openDatabase } =
  await import('../server/db.js')
const { createApp } = await import('../server/app.js')
const app = createApp()
const cookies = new Map()

async function request(url, { user = 'user1', method = 'GET', body, raw } = {}) {
  return app.request(url, {
    method,
    headers: {
      ...(user ? { Cookie: cookies.get(user) } : {}),
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

async function jsonResponse(response, status) {
  // 先断言 HTTP 状态，避免未实现路由的纯文本 404 被误报为 JSON 解析失败。
  assert.equal(response.status, status)
  assert.match(
    response.headers.get('content-type') || '',
    /^application\/json\b/,
    '接口必须返回约定的 JSON 响应',
  )
  return response.json()
}

function fixture({ owner = 1, author = 1, content = '原评论内容', ageHours = 0, reply = false } = {}) {
  const db = getDatabase()
  const postId = Number(
    db.prepare('INSERT INTO posts (user_id, content) VALUES (?, ?)').run(owner, '编辑回归动态')
      .lastInsertRowid,
  )
  const insert = db.prepare(
    "INSERT INTO comments (post_id, user_id, reply_to, content, created_at) VALUES (?, ?, ?, ?, datetime('now', ?))",
  )
  const rootId = Number(insert.run(postId, author, null, content, `-${ageHours} hours`).lastInsertRowid)
  const commentId = reply
    ? Number(insert.run(postId, author, rootId, '原回复内容', `-${ageHours} hours`).lastInsertRowid)
    : rootId
  return { postId, rootId, commentId, url: `/api/posts/${postId}/comments/${commentId}` }
}

function stored(id) {
  return { ...getDatabase().prepare('SELECT * FROM comments WHERE id = ?').get(id) }
}

async function comments(postId, user = 'user1') {
  return (await jsonResponse(await request(`/api/posts/${postId}/comments`, { user }), 200)).comments
}

before(async () => {
  initializeStorage()
  for (const [username, password] of [
    ['user1', 'pass1'],
    ['user2', 'pass2'],
  ]) {
    const response = await app.request('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    assert.equal(response.status, 200, '隔离账号必须能通过真实登录接口认证')
    cookies.set(username, response.headers.get('set-cookie').split(';')[0])
  }
})

after(() => {
  closeDatabase()
  rmSync(dataDir, { recursive: true, force: true })
})

for (const reply of [false, true]) {
  test(`EX-1：作者编辑${reply ? '回复' : '根评论'}后保持 ID、发布时间及重启持久化`, async () => {
    const { postId, commentId, rootId, url } = fixture({ reply })
    const original = stored(commentId)
    const beforeCount = getDatabase().prepare('SELECT COUNT(*) AS total FROM comments').get().total
    const content = '修改后的回复\n第二行'
    const { ok, comment } = await jsonResponse(await request(url, { method: 'PUT', body: { content } }), 200)
    assert.equal(ok, true)
    assert.deepEqual(
      {
        id: comment.id,
        content: comment.content,
        created_at: comment.created_at,
        user_id: comment.user_id,
        author: comment.author,
        avatarUrl: comment.avatarUrl,
        reply_to: comment.reply_to,
        reply_author: comment.reply_author,
        replyAvatarUrl: comment.replyAvatarUrl,
        reply_content: comment.reply_content,
        canEdit: comment.canEdit,
      },
      {
        id: commentId,
        content,
        created_at: original.created_at,
        user_id: 1,
        author: 'user1',
        avatarUrl: null,
        reply_to: reply ? rootId : null,
        reply_author: reply ? 'user1' : null,
        replyAvatarUrl: null,
        reply_content: reply ? '原评论内容' : null,
        canEdit: true,
      },
    )
    assert.match(comment.updated_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    assert.ok(Math.abs(Date.now() - Date.parse(comment.updated_at.replace(' ', 'T') + 'Z')) < 5000)
    assert.equal(getDatabase().prepare('SELECT COUNT(*) AS total FROM comments').get().total, beforeCount)
    closeDatabase()
    openDatabase()
    const reread = (await comments(postId)).find((row) => row.id === commentId)
    assert.equal(reread.content, content)
    assert.equal(reread.created_at, original.created_at)
    assert.equal(reread.updated_at, comment.updated_at)
    assert.equal(reread.canEdit, true)
  })
}

test('EX-1：新发表根评论和回复返回可编辑标志及空更新时间', async () => {
  const { postId, rootId } = fixture()
  for (const replyToId of [null, rootId]) {
    const created = await jsonResponse(
      await request(`/api/posts/${postId}/comments`, {
        method: 'POST',
        body: { content: '刚发表', replyToId },
      }),
      200,
    )
    assert.equal(created.updated_at, null)
    assert.equal(created.canEdit, true)
    assert.equal(created.reply_to, replyToId)
    const row = (await comments(postId)).find((item) => item.id === created.id)
    assert.equal(row.updated_at, null)
    assert.equal(row.canEdit, true)
  }
})

test('EX-1：编辑不再次发送 Web Push，不产生新评论或通知 ID', async (context) => {
  const { postId, rootId } = fixture()
  const receiver = createECDH('prime256v1')
  receiver.generateKeys()
  const { saveSubscription } = await import('../server/push.js')
  const endpoint = 'https://fcm.googleapis.com/comments-edit-regression'
  saveSubscription(2, {
    endpoint,
    p256dh: receiver.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  })
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response('', { status: 201 }))
  try {
    const created = await jsonResponse(
      await request(`/api/posts/${postId}/comments`, {
        method: 'POST',
        body: { content: '新回复需要通知', replyToId: rootId },
      }),
      200,
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(fetch.mock.callCount(), 1, '阳性对照：新发表确实触发一次推送')
    const notifications = await jsonResponse(await request('/api/notifications', { user: 'user2' }), 200)
    const idsBefore = notifications.items.map((item) => item.id)
    await jsonResponse(
      await request(`/api/posts/${postId}/comments/${created.id}`, {
        method: 'PUT',
        body: { content: '只修改已有回复' },
      }),
      200,
    )
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(fetch.mock.callCount(), 1, '保存编辑不能再触发推送')
    const after = await jsonResponse(await request('/api/notifications', { user: 'user2' }), 200)
    assert.deepEqual(
      after.items.map((item) => item.id),
      idsBefore,
    )
  } finally {
    getDatabase().prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint)
  }
})

test('EX-2：编辑父评论后子回复引用立即读取最新内容', async () => {
  const { postId, rootId, commentId } = fixture({ reply: true })
  await jsonResponse(
    await request(`/api/posts/${postId}/comments/${rootId}`, {
      method: 'PUT',
      body: { content: '更新后的父评论' },
    }),
    200,
  )
  assert.equal((await comments(postId)).find((row) => row.id === commentId).reply_content, '更新后的父评论')
})

test('EX-3：仅首尾空白变化不误标已编辑', async () => {
  const { postId, commentId, url } = fixture({ content: '原文' })
  const { comment } = await jsonResponse(
    await request(url, { method: 'PUT', body: { content: '  原文  ' } }),
    200,
  )
  assert.equal(comment.content, '原文')
  assert.equal(comment.updated_at, null)
  assert.equal((await comments(postId)).find((row) => row.id === commentId).updated_at, null)
})

test('EX-3：已编辑内容再次原样保存不改写更新时间', async () => {
  const { commentId, url } = fixture()
  await jsonResponse(await request(url, { method: 'PUT', body: { content: '已修改' } }), 200)
  getDatabase()
    .prepare('UPDATE comments SET updated_at = ? WHERE id = ?')
    .run('2026-01-01 00:00:00', commentId)
  const before = stored(commentId)
  const { comment } = await jsonResponse(
    await request(url, { method: 'PUT', body: { content: '\n已修改  ' } }),
    200,
  )
  assert.equal(comment.updated_at, before.updated_at)
  assert.deepEqual(stored(commentId), before)
})

for (const method of ['POST', 'PUT']) {
  for (const [label, input, expected] of [
    ['保留内部空格和空行', '  第一行\r\n第 二行\r\n\r\n第三行  ', '第一行\n第 二行\n\n第三行'],
    ['按规范化后500字判断长度', '界'.repeat(498) + '\r\n末', '界'.repeat(498) + '\n末'],
  ]) {
    test(`EX-4：${method} 统一 CRLF，${label}`, async () => {
      const { postId, url } = fixture()
      const result = await jsonResponse(
        await request(method === 'POST' ? `/api/posts/${postId}/comments` : url, {
          method,
          body: { content: input },
        }),
        200,
      )
      const comment = method === 'POST' ? result : result.comment
      assert.equal(comment.content, expected)
      assert.equal(stored(comment.id).content, expected)
      assert.equal((await comments(postId)).find((row) => row.id === comment.id).content, expected)
    })
  }
}

test('EX-5：未登录编辑返回401且不修改数据库', async () => {
  const { commentId, url } = fixture()
  const before = stored(commentId)
  assert.deepEqual(
    await jsonResponse(await request(url, { user: null, method: 'PUT', body: { content: '越权修改' } }), 401),
    { error: '请先登录' },
  )
  assert.deepEqual(stored(commentId), before)
})

for (const owner of [1, 2]) {
  test(`EX-6：${owner === 1 ? '动态作者' : '其他用户'}不能编辑他人的评论`, async () => {
    const { commentId, url } = fixture({ owner, author: 2 })
    const before = stored(commentId)
    assert.deepEqual(
      await jsonResponse(await request(url, { method: 'PUT', body: { content: '越权修改' } }), 403),
      { error: '只能编辑自己的评论' },
    )
    assert.deepEqual(stored(commentId), before)
  })
}

for (const user of ['user1', null]) {
  test(`EX-6：${user ? '非作者' : '访客'}读取列表时 canEdit 为 false`, async () => {
    const { postId, commentId } = fixture({ author: 2 })
    assert.equal((await comments(postId, user)).find((row) => row.id === commentId).canEdit, false)
  })
}

test('EX-7：超过24小时拒绝编辑且不修改数据库', async () => {
  const { commentId, url } = fixture({ ageHours: 25 })
  const before = stored(commentId)
  assert.deepEqual(
    await jsonResponse(await request(url, { method: 'PUT', body: { content: '过期修改' } }), 403),
    { error: '评论发布超过 24 小时,不能再编辑' },
  )
  assert.deepEqual(stored(commentId), before)
})

test('EX-7：超过24小时的本人评论不再返回编辑权限', async () => {
  const { postId, commentId } = fixture({ ageHours: 25 })
  assert.equal((await comments(postId)).find((row) => row.id === commentId).canEdit, false)
})

for (const [label, body, raw, message] of [
  ['空内容', { content: '' }, undefined, '评论不能为空'],
  ['纯空白', { content: '   \n\t  ' }, undefined, '评论不能为空'],
  ['畸形JSON', undefined, '{"content":', '评论不能为空'],
  ['501字', { content: '界'.repeat(501) }, undefined, '评论不超过 500 字'],
]) {
  test(`EX-8：${label}返回400且不修改原内容`, async () => {
    const { commentId, url } = fixture()
    const before = stored(commentId)
    assert.deepEqual(await jsonResponse(await request(url, { method: 'PUT', body, raw }), 400), {
      error: message,
    })
    assert.deepEqual(stored(commentId), before)
  })
}

test('EX-8：500字整可以保存', async () => {
  const { commentId, url } = fixture()
  const content = '界'.repeat(500)
  const { comment } = await jsonResponse(await request(url, { method: 'PUT', body: { content } }), 200)
  assert.equal(comment.content, content)
  assert.equal(stored(commentId).content, content)
})

for (const mismatch of ['跨动态', '动态不存在', '评论不存在', '非法动态ID', '非法评论ID']) {
  test(`EX-9：${mismatch}返回404且不修改任何评论`, async () => {
    const { postId, commentId } = fixture()
    const other = fixture()
    const paths = {
      跨动态: `/api/posts/${other.postId}/comments/${commentId}`,
      动态不存在: `/api/posts/99999/comments/${commentId}`,
      评论不存在: `/api/posts/${postId}/comments/99999`,
      非法动态ID: `/api/posts/abc/comments/${commentId}`,
      非法评论ID: `/api/posts/${postId}/comments/abc`,
    }
    const before = getDatabase().prepare('SELECT * FROM comments ORDER BY id').all()
    assert.deepEqual(
      await jsonResponse(
        await request(paths[mismatch], { method: 'PUT', body: { content: '不应写入' } }),
        404,
      ),
      { error: '评论不存在' },
    )
    assert.deepEqual(getDatabase().prepare('SELECT * FROM comments ORDER BY id').all(), before)
  })
}

test('EX-10：旧库补齐可空 updated_at，重复初始化保留历史内容和回复关系', () => {
  const legacy = new DatabaseSync(path.join(dataDir, 'legacy-comments.db'))
  try {
    legacy.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, name TEXT UNIQUE, pass_hash TEXT);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, content TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE comments (id INTEGER PRIMARY KEY, post_id INTEGER, user_id INTEGER, reply_to INTEGER, content TEXT, created_at TEXT);
      INSERT INTO users VALUES (1, 'legacy', '旧用户', 'unused');
      INSERT INTO posts VALUES (1, 1, '旧动态', '2025-01-01 00:00:00', '2025-01-01 00:00:00');
      INSERT INTO comments VALUES (1, 1, 1, NULL, '旧评论\n第二行', '2025-01-01 00:00:00');
      INSERT INTO comments VALUES (2, 1, 1, 1, '旧回复', '2025-01-01 00:00:01');
    `)
    const history = legacy
      .prepare('SELECT * FROM comments ORDER BY id')
      .all()
      .map((row) => ({ ...row, updated_at: null }))
    initializeDatabase(legacy, { seed: false })
    const column = legacy
      .prepare('PRAGMA table_info(comments)')
      .all()
      .find((item) => item.name === 'updated_at')
    assert.ok(column, '启动时必须迁移 comments.updated_at 列')
    assert.equal(column.notnull, 0)
    assert.deepEqual(
      legacy
        .prepare('SELECT * FROM comments ORDER BY id')
        .all()
        .map((row) => ({ ...row })),
      history,
    )
    initializeDatabase(legacy, { seed: false })
    assert.deepEqual(
      legacy
        .prepare('SELECT * FROM comments ORDER BY id')
        .all()
        .map((row) => ({ ...row })),
      history,
    )
  } finally {
    legacy.close()
  }
})
