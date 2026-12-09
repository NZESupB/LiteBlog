import { db, getUserSetting, setUserSetting } from '../db.js'
import { requireAuth } from '../auth.js'
import {
  vapidPublicKey,
  saveSubscription,
  removeSubscription,
  pushToUser,
  isValidSubscription,
} from '../push.js'
import { siteConfig, attachAvatars, postOr404, withinEditWindow } from '../services/site.js'

// 评论行的完整读取形状：根评论与回复共用同一套关联查询，编辑响应也复用它。
const COMMENT_SELECT = `SELECT c.id, c.content, c.created_at, c.updated_at, c.user_id, c.reply_to,
  u.name AS author, u.avatar_filename,
  reply_user.name AS reply_author, reply_user.avatar_filename AS reply_avatar_filename,
  reply.content AS reply_content
  FROM comments c JOIN users u ON u.id = c.user_id
  LEFT JOIN comments reply ON reply.id = c.reply_to AND reply.post_id = c.post_id
  LEFT JOIN users reply_user ON reply_user.id = reply.user_id`

// 仅作者本人、且在发布后 24 小时内可编辑；前端只依赖这个服务端标志控制入口显示。
function canEditComment(row, me) {
  return Boolean(row && me && row.user_id === me.id && withinEditWindow(row))
}

// CRLF 统一为 LF 后去除首尾空白，保留内部换行与空格。
const normalizeCommentContent = (value) => String(value ?? '').replace(/\r\n/g, '\n').trim()

// 请求体必须是 JSON 对象。JSON null、数组与标量一律当作没有可用正文，
// 避免解引用空值抛 500。
async function readCommentBody(c) {
  const raw = await c.req.json().catch(() => null)
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

// content 必须是字符串：对象/数字按「没有正文」处理，不能写成「[object Object]」。
const commentContent = (body) =>
  typeof body.content === 'string' ? normalizeCommentContent(body.content) : ''

function readComment(postId, commentId) {
  const row = db.prepare(`${COMMENT_SELECT} WHERE c.id = ? AND c.post_id = ?`).get(commentId, postId)
  return row ? attachAvatars([row])[0] : null
}

const postStillExists = (postId) => Boolean(db.prepare('SELECT id FROM posts WHERE id = ?').get(postId))

export function registerComments(app) {
  app.get('/api/posts/:id/comments', (c) => {
    const [post, error] = postOr404(c)
    if (error) return error
    const me = c.get('user')
    if (siteConfig().privateMode && !me && !post.public_text)
      return c.json({ error: '请先登录' }, 401)
    const rows = db.prepare(`${COMMENT_SELECT} WHERE c.post_id = ? ORDER BY c.id ASC`).all(post.id)
    return c.json({
      comments: attachAvatars(rows).map((row) => ({ ...row, canEdit: canEditComment(row, me) })),
    })
  })
  app.post('/api/posts/:id/comments', requireAuth, async (c) => {
    const [post, error] = postOr404(c)
    if (error) return error
    const body = await readCommentBody(c),
      content = commentContent(body)
    if (!content) return c.json({ error: '评论不能为空' }, 400)
    if (content.length > 500) return c.json({ error: '评论不超过 500 字' }, 400)
    const replyToId = body.replyToId == null || body.replyToId === '' ? null : Number(body.replyToId)
    if (replyToId !== null && (!Number.isSafeInteger(replyToId) || replyToId < 1))
      return c.json({ error: '回复目标无效' }, 400)
    let replyAuthor = null,
      replyUserId = null
    if (replyToId !== null) {
      const reply = db
        .prepare(
          'SELECT c.id, c.user_id, u.name AS author FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.post_id = ?',
        )
        .get(replyToId, post.id)
      if (!reply) return c.json({ error: '回复的评论不存在' }, 400)
      replyAuthor = reply.author
      replyUserId = reply.user_id
    }
    const me = c.get('user')
    // 读请求体期间动态可能已被删除：写入前同步确认一次，别让外键失败变成 500。
    if (!postStillExists(post.id)) return c.json({ error: '动态不存在' }, 404)
    const { lastInsertRowid } = db
      .prepare('INSERT INTO comments (post_id, user_id, reply_to, content) VALUES (?, ?, ?, ?)')
      .run(post.id, me.id, replyToId, content)
    pushComment({ commentId: Number(lastInsertRowid), postId: post.id, author: me, content, replyUserId })
    const row = readComment(post.id, Number(lastInsertRowid))
    return c.json({ ...row, canEdit: true })
  })
  app.put('/api/posts/:id/comments/:cid', requireAuth, async (c) => {
    const postId = Number(c.req.param('id')),
      commentId = Number(c.req.param('cid'))
    // 先把请求体读完再读记录：之后到写入之间不再 await，评论不会被别的请求删走。
    const body = await readCommentBody(c)
    // 动态不存在、评论不存在或跨动态错配一律按「评论不存在」返回，不泄露动态是否存在。
    const comment =
      Number.isSafeInteger(postId) && postId > 0 && Number.isSafeInteger(commentId) && commentId > 0
        ? readComment(postId, commentId)
        : null
    if (!comment) return c.json({ error: '评论不存在' }, 404)
    const me = c.get('user')
    if (comment.user_id !== me.id) return c.json({ error: '只能编辑自己的评论' }, 403)
    if (!withinEditWindow(comment))
      return c.json({ error: '评论发布超过 24 小时,不能再编辑' }, 403)
    const content = commentContent(body)
    if (!content) return c.json({ error: '评论不能为空' }, 400)
    if (content.length > 500) return c.json({ error: '评论不超过 500 字' }, 400)
    // 内容未变时不改写 updated_at，避免把仅首尾空白差异的一次保存标成「已编辑」。
    if (content !== comment.content) {
      const { changes } = db
        .prepare(
          "UPDATE comments SET content = ?, updated_at = datetime('now') WHERE id = ? AND post_id = ?",
        )
        .run(content, comment.id, postId)
      // 权限校验之后才被删除：按约定回 404，不要给出看似成功的响应。
      if (!changes) return c.json({ error: '评论不存在' }, 404)
    }
    const row = readComment(postId, comment.id)
    if (!row) return c.json({ error: '评论不存在' }, 404)
    return c.json({ ok: true, comment: { ...row, canEdit: canEditComment(row, me) } })
  })
  app.delete('/api/posts/:id/comments/:cid', requireAuth, (c) => {
    const comment = db
      .prepare(
        'SELECT c.id, c.post_id, c.user_id, c.created_at, p.user_id AS post_owner FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.post_id = ?',
      )
      .get(Number(c.req.param('cid')), Number(c.req.param('id')))
    if (!comment) return c.json({ error: '评论不存在' }, 404)
    const me = c.get('user')
    if (comment.user_id !== me.id && comment.post_owner !== me.id)
      return c.json({ error: '只能删除自己的评论或自己动态下的评论' }, 403)
    if (!withinEditWindow(comment)) return c.json({ error: '评论发布超过 24 小时,不能再删除' }, 403)
    db.prepare('UPDATE comments SET reply_to = NULL WHERE reply_to = ?').run(comment.id)
    db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id)
    return c.json({ ok: true })
  })
  app.get('/api/notifications', requireAuth, (c) => {
    const me = c.get('user'),
      seenId = Number(getUserSetting(me.id, 'comments_seen_id', '0')) || 0
    const items = db
      .prepare(
        `SELECT c.id, c.post_id, c.content, c.created_at, u.name AS author, substr(p.content, 1, 60) AS post_excerpt,
      (reply.user_id = ?) AS reply_to_me FROM comments c JOIN users u ON u.id = c.user_id JOIN posts p ON p.id = c.post_id
      LEFT JOIN comments reply ON reply.id = c.reply_to WHERE c.id > ? AND c.user_id != ? ORDER BY c.id DESC LIMIT 20`,
      )
      .all(me.id, seenId, me.id)
    return c.json({ items: items.map((item) => ({ ...item, reply_to_me: Boolean(item.reply_to_me) })) })
  })
  app.post('/api/notifications/read', requireAuth, (c) => {
    setUserSetting(
      c.get('user').id,
      'comments_seen_id',
      String(db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM comments').get().m),
    )
    return c.json({ ok: true })
  })
  app.get('/api/push/key', requireAuth, (c) => c.json({ key: vapidPublicKey() }))
  app.post('/api/push/subscribe', requireAuth, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) || {}
    const subscription = {
      endpoint: String(body.endpoint ?? ''),
      p256dh: String(body.keys?.p256dh ?? ''),
      auth: String(body.keys?.auth ?? ''),
    }
    if (!isValidSubscription(subscription)) return c.json({ error: '订阅信息无效' }, 400)
    saveSubscription(c.get('user').id, subscription)
    return c.json({ ok: true })
  })
  app.post('/api/push/unsubscribe', requireAuth, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) || {}
    removeSubscription(c.get('user').id, String(body.endpoint ?? ''))
    return c.json({ ok: true })
  })
}
function pushComment({ commentId, postId, author, content, replyUserId }) {
  const excerpt = content.length > 80 ? content.slice(0, 80) + '…' : content
  for (const { id } of db.prepare('SELECT id FROM users WHERE id != ?').all(author.id)) {
    pushToUser(id, {
      title: `${author.name} · ${siteConfig().title}`,
      body: `${id === replyUserId ? '回复了你' : '评论了'}: ${excerpt}`,
      tag: `comment-${commentId}`,
      postId,
      commentId,
    })
  }
}
