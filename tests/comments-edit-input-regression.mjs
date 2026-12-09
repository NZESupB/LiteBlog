// 回复编辑的输入校验与写入竞态回归：请求体类型必须被拒绝，校验后记录被删要回 404。
// 执行：node tests/comments-edit-input-regression.mjs
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { PROJECT_ROOT, setConfigForTests } from '../server/config.js'

mkdirSync(path.join(PROJECT_ROOT, 'data'), { recursive: true })
const dataDir = mkdtempSync(path.join(PROJECT_ROOT, 'data', 'comments-edit-input-'))
setConfigForTests({
  server: { dataDir },
  security: { jwtSecret: randomBytes(32).toString('hex') },
  site: { privateMode: false },
  storage: { backend: 'local' },
})
const { initializeStorage, initializeDatabase, getDatabase, closeDatabase } =
  await import('../server/db.js')
const { createApp } = await import('../server/app.js')
const app = createApp()

let cookie = ''
const send = (url, { method = 'GET', body } = {}) =>
  app.request(url, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body }),
  })

const stored = (id) => ({ ...getDatabase().prepare('SELECT * FROM comments WHERE id = ?').get(id) })

function fixture(content = '原文') {
  const db = getDatabase()
  const postId = Number(
    db.prepare('INSERT INTO posts (user_id, content) VALUES (1, ?)').run('输入校验动态').lastInsertRowid,
  )
  const commentId = Number(
    db.prepare('INSERT INTO comments (post_id, user_id, content) VALUES (?, 1, ?)').run(postId, content)
      .lastInsertRowid,
  )
  return { postId, commentId, url: `/api/posts/${postId}/comments/${commentId}` }
}

before(async () => {
  initializeStorage()
  const response = await app.request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'user1', password: 'pass1' }),
  })
  assert.equal(response.status, 200)
  cookie = response.headers.get('set-cookie').split(';')[0]
})

after(() => {
  closeDatabase()
  rmSync(dataDir, { recursive: true, force: true })
})

// JSON null、数组与标量都不是可用的正文；body.content 为对象时更不能被写成「[object Object]」。
for (const [label, raw] of [
  ['请求体为 JSON null', 'null'],
  ['请求体为数组', '[1,2]'],
  ['请求体为字符串', '"文本"'],
  ['content 为对象', JSON.stringify({ content: { a: 1 } })],
  ['content 为数字', JSON.stringify({ content: 123 })],
  ['content 为 null', JSON.stringify({ content: null })],
]) {
  test(`EX-8 编辑时${label}返回 400 且不改动原文`, async () => {
    const { commentId, url } = fixture()
    const before = stored(commentId)
    const response = await send(url, { method: 'PUT', body: raw })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: '评论不能为空' })
    assert.deepEqual(stored(commentId), before)
    assert.notEqual(stored(commentId).content, '[object Object]')
  })

  test(`EX-8 发表时${label}返回 400 且不写入评论`, async () => {
    const { postId } = fixture()
    const total = () => getDatabase().prepare('SELECT COUNT(*) AS n FROM comments').get().n
    const before = total()
    const response = await send(`/api/posts/${postId}/comments`, { method: 'POST', body: raw })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: '评论不能为空' })
    assert.equal(total(), before)
  })
}

test('EX-9 等待请求体期间评论被删除时编辑返回 404 而不是 500', async () => {
  const { commentId, url } = fixture()
  const encoder = new TextEncoder()
  let releaseBody = () => {}
  const bodyGate = new Promise((resolve) => {
    releaseBody = resolve
  })
  // 慢速请求体：服务端还在读 body 时，另一条正常请求把这条评论删掉。
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode('{"content":'))
      await bodyGate
      controller.enqueue(encoder.encode('"竞态改写"}'))
      controller.close()
    },
  })
  const request = new Request(`http://localhost${url}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body,
    duplex: 'half',
  })
  const pending = app.request(request)
  await new Promise((resolve) => setTimeout(resolve, 20))
  const removed = await send(url, { method: 'DELETE' })
  assert.equal(removed.status, 200, '删除请求本身必须成功，否则这条用例失去意义')
  releaseBody()
  const response = await pending
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: '评论不存在' })
  assert.deepEqual(stored(commentId), {})
})

test('EX-1 合法编辑仍然保存并返回可空更新时间', async () => {
  const { commentId, url } = fixture()
  const response = await send(url, {
    method: 'PUT',
    body: JSON.stringify({ content: '改过了\r\n第二行  ' }),
  })
  assert.equal(response.status, 200)
  const { ok, comment } = await response.json()
  assert.equal(ok, true)
  assert.equal(comment.content, '改过了\n第二行')
  assert.match(comment.updated_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  assert.equal(stored(commentId).content, '改过了\n第二行')
})
