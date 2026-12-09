// 同一评论的在途写入要在整个应用会话内串行，而不是按评论区实例。
// 时间轴和详情页各挂载一份评论区（详情页还用 key 强制重挂载，Pages.tsx:20），
// 队列若挂在组件实例上，旧实例的在途请求对新实例就是不可见的：进入详情后可以
// 再对同一条评论发一次 PUT，先发的那笔后落库，把已确认的正文静默改回去。
// 评论 ID 在库里全局唯一，所以按评论 ID 记账，最后一笔在途写入结束后清掉条目。
const queues = new Map()

/**
 * 把一个写入任务排到该评论已有写入之后。不同评论互不等待。
 * @template T
 * @param {number} commentId
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export function enqueueCommentWrite(commentId, run) {
  const entry = queues.get(commentId) ?? { tail: Promise.resolve(), pending: 0 }
  queues.set(commentId, entry)
  entry.pending += 1
  // 前一笔失败（网络错误、400/404）不能卡住后面排队的写入，所以两种结果都接着跑。
  const write = entry.tail.then(run, run)
  entry.tail = write
  return write.finally(() => {
    entry.pending -= 1
    // 只清自己这一笔还独占的条目：期间又排进来的写入会继续用同一个条目。
    if (entry.pending <= 0 && queues.get(commentId) === entry) queues.delete(commentId)
  })
}

// 记账条目数：回归用例用它确认最后一笔写入结束后条目已清掉，不会按评论无限增长。
export function writeQueueSize() {
  return queues.size
}
