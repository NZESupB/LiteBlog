// 同一评论写入队列的回归：串行、按评论隔离、失败不阻塞、最后一笔结束后清理。
// 执行：node tests/comment-write-queue-regression.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { enqueueCommentWrite, writeQueueSize } from '../frontend/src/features/comments/write-queue.js'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred() {
  let resolve = () => {}
  let reject = () => {}
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('WQ-1 同一评论的写入严格串行，后一笔等前一笔结束才开始', async () => {
  const events = []
  const first = deferred()
  const one = enqueueCommentWrite(101, async () => {
    events.push('start:1')
    await first.promise
    events.push('end:1')
    return 'v1'
  })
  // 模拟另一个评论区实例（重挂载后的详情页）排进来的第二笔：
  // 队列在模块级，所以它看得到第一笔还在路上。
  const two = enqueueCommentWrite(101, async () => {
    events.push('start:2')
    return 'v2'
  })
  await tick()
  assert.deepEqual(events, ['start:1'], '第一笔未结束时第二笔不能开始')

  first.resolve()
  assert.equal(await one, 'v1')
  assert.equal(await two, 'v2')
  assert.deepEqual(events, ['start:1', 'end:1', 'start:2'])
})

test('WQ-2 不同评论各自排队，互不等待', async () => {
  const events = []
  const first = deferred()
  const one = enqueueCommentWrite(102, async () => {
    events.push('start:102')
    await first.promise
    events.push('end:102')
  })
  const two = enqueueCommentWrite(103, async () => {
    events.push('start:103')
  })
  await tick()
  assert.deepEqual(events, ['start:102', 'start:103'], '另一条评论不能被前一条的在途写入挡住')
  first.resolve()
  await Promise.all([one, two])
})

test('WQ-3 前一笔失败不阻塞后面排队的写入', async () => {
  const events = []
  const one = enqueueCommentWrite(104, async () => {
    events.push('fail')
    throw new Error('网络错误')
  })
  const two = enqueueCommentWrite(104, async () => {
    events.push('next')
    return 'v2'
  })
  await assert.rejects(one, /网络错误/)
  assert.equal(await two, 'v2')
  assert.deepEqual(events, ['fail', 'next'])
})

test('WQ-4 最后一笔在途写入结束后清掉记账条目', async () => {
  const before = writeQueueSize()
  const one = enqueueCommentWrite(105, async () => 'v1')
  const two = enqueueCommentWrite(105, async () => 'v2')
  // 期间新排进来的写入会继续复用同一个条目，只有全部结束才清掉。
  assert.equal(writeQueueSize(), before + 1)
  await Promise.all([one, two])
  assert.equal(writeQueueSize(), before, '条目必须清理，不能按评论无限增长')
})

test('WQ-5 清理后再次写入仍然是立即开始的新一轮', async () => {
  await enqueueCommentWrite(106, async () => 'v1')
  assert.equal(writeQueueSize(), 0)
  let started = false
  await enqueueCommentWrite(106, async () => {
    started = true
  })
  assert.equal(started, true)
  assert.equal(writeQueueSize(), 0)
})
