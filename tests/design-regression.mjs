// 使用内置断言验证改版涉及的页面资源与图文流程,不引入测试依赖。
// 执行: node tests/design-regression.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import vm from 'node:vm'

const root = fileURLToPath(new URL('../', import.meta.url))
mkdirSync(path.join(root, 'data'), { recursive: true })
const dataDir = mkdtempSync(path.join(root, 'data', 'design-regression-'))
const { setConfigForTests } = await import('../server/config.js')
setConfigForTests({
  server: { dataDir },
  security: { jwtSecret: 'isolated-design-regression' },
  site: { privateMode: true },
  storage: { backend: 'local' },
})

let db
try {
  const { app } = await import('../server/index.js')
  ;({ db } = await import('../server/db.js'))
  let cookie = ''
  async function request(url, { method = 'GET', body, authenticated = true } = {}) {
    const headers = new Headers()
    if (cookie && authenticated) headers.set('Cookie', cookie)
    if (body && !(body instanceof FormData)) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(body)
    }
    return app.request(url, { method, headers, body })
  }
  const login = await request('/api/login', { method: 'POST', body: { username: 'user1', password: 'pass1' } })
  assert.equal(login.status, 200)
  cookie = login.headers.get('set-cookie').split(';')[0]
  const draftId = 'design-regression-draft'
  assert.equal((await request('/api/drafts', { method: 'POST', body: { id: draftId } })).status, 200)
  const imageConfig = await request('/api/image-jobs/config')
  assert.equal(imageConfig.status, 200)
  const imageConfigBody = await imageConfig.json()
  assert.equal(imageConfigBody.model, 'gpt-image-2')
  assert.equal(imageConfigBody.baseUrl, '')
  assert.equal((await request('/api/image-jobs/config', { method: 'PUT', body: { baseUrl: 'https://img.test/v1', apiKey: 'test-key' } })).status, 200)
  const savedImageConfig = await (await request('/api/image-jobs/config')).json()
  assert.equal(savedImageConfig.baseUrl, 'https://img.test/v1')
  assert.equal(savedImageConfig.hasApiKey, true)

  const avatarForm = new FormData()
  avatarForm.append('avatar', new Blob([readFileSync(path.join(root, 'public/images/journal-cover.jpg'))], { type: 'image/jpeg' }), 'avatar.jpg')
  const invalidAvatarForm = new FormData()
  invalidAvatarForm.append('avatar', new Blob(['not an image'], { type: 'image/jpeg' }), 'avatar.jpg')
  assert.equal((await request('/api/profile/avatar', { method: 'POST', body: invalidAvatarForm })).status, 400)
  const avatarUpload = await request('/api/profile/avatar', { method: 'POST', body: avatarForm })
  assert.equal(avatarUpload.status, 200)
  const avatar = await avatarUpload.json()
  assert.match(avatar.avatarUrl, /^\/avatars\/avatar-1-/)
  assert.equal((await request(avatar.avatarUrl)).status, 200)
  assert.equal((await (await request('/api/site')).json()).user.avatarUrl, avatar.avatarUrl)

  const form = new FormData()
  form.append('image', new Blob([readFileSync(path.join(root, 'public/images/journal-cover.jpg'))], { type: 'image/jpeg' }), 'cover.jpg')
  form.append('draftId', draftId)
  const uploaded = await request('/api/uploads', { method: 'POST', body: form })
  assert.equal(uploaded.status, 200)
  const upload = await uploaded.json()
  const published = await request('/api/posts', { method: 'POST', body: { draftId, content: '改版回归：一起记录今天。', images: [upload.filename] } })
  assert.ok(published.ok)
  const { id } = await published.json()
  const { posts } = await (await request('/api/posts')).json()
  assert.equal(posts[0].id, id)
  assert.equal(posts[0].content, '改版回归：一起记录今天。')
  assert.equal(posts[0].images.length, 1)
  assert.equal(posts[0].avatarUrl, avatar.avatarUrl)
  const draftSnapshot = await (await request(`/api/drafts/${draftId}`)).json()
  assert.equal(draftSnapshot.draft.status, 'published')
  assert.equal((await request('/api/drafts', { method: 'POST', body: { id: draftId } })).status, 200)
  const duplicatePublish = await request('/api/posts', { method: 'POST', body: { draftId, content: '改版回归：一起记录今天。', images: [upload.filename] } })
  assert.equal((await duplicatePublish.json()).id, id)

  // 同一张图片不能把另一位用户或另一份草稿的待引用归属覆盖掉。
  const user1Cookie = cookie
  const user2Login = await request('/api/login', { method: 'POST', body: { username: 'user2', password: 'pass2' } })
  assert.equal(user2Login.status, 200)
  const user2Cookie = user2Login.headers.get('set-cookie').split(';')[0]
  cookie = user2Cookie
  await request('/api/drafts', { method: 'POST', body: { id: 'other-user-draft' } })
  const otherUserForm = new FormData()
  otherUserForm.append('image', new Blob([readFileSync(path.join(root, 'public/images/journal-cover.jpg'))], { type: 'image/jpeg' }), 'cover.jpg')
  otherUserForm.append('draftId', 'other-user-draft')
  const otherUserUpload = await request('/api/uploads', { method: 'POST', body: otherUserForm })
  assert.equal(otherUserUpload.status, 200)
  assert.notEqual((await otherUserUpload.json()).filename, upload.filename)
  await request('/api/drafts/other-user-draft', { method: 'DELETE' })

  cookie = user1Cookie
  await request('/api/drafts', { method: 'POST', body: { id: 'same-user-draft-a' } })
  await request('/api/drafts', { method: 'POST', body: { id: 'same-user-draft-b' } })
  const sameUserForm = () => {
    const next = new FormData()
    next.append('image', new Blob([readFileSync(path.join(root, 'public/images/journal-cover.jpg'))], { type: 'image/jpeg' }), 'cover.jpg')
    return next
  }
  const sameUserFormA = sameUserForm()
  sameUserFormA.append('draftId', 'same-user-draft-a')
  const sameUserUploadA = await request('/api/uploads', { method: 'POST', body: sameUserFormA })
  const sameUserNameA = (await sameUserUploadA.json()).filename
  const sameUserFormB = sameUserForm()
  sameUserFormB.append('draftId', 'same-user-draft-b')
  const sameUserUploadB = await request('/api/uploads', { method: 'POST', body: sameUserFormB })
  const sameUserNameB = (await sameUserUploadB.json()).filename
  assert.notEqual(sameUserNameA, sameUserNameB)
  const sameUserDraftA = await (await request('/api/drafts/same-user-draft-a')).json()
  assert.equal(sameUserDraftA.pending.length, 1)
  assert.equal(sameUserDraftA.pending[0].filename, sameUserNameA)
  await request('/api/drafts/same-user-draft-a', { method: 'DELETE' })
  await request('/api/drafts/same-user-draft-b', { method: 'DELETE' })

  const abandonedDraft = 'design-regression-abandoned'
  await request('/api/drafts', { method: 'POST', body: { id: abandonedDraft } })
  assert.equal((await request(`/api/drafts/${abandonedDraft}`, { method: 'DELETE' })).status, 200)
  assert.equal((await (await request(`/api/drafts/${abandonedDraft}`)).json()).draft.status, 'abandoned')
  const gallery = await (await request('/api/gallery')).json()
  assert.equal(gallery.images.length, 1)
  assert.equal((await request(gallery.images[0].url)).status, 200)
  assert.equal((await (await request('/api/posts/archive?tz=-480')).json()).total, 1)

  const guestPosts = await (await request('/api/posts', { authenticated: false })).json()
  assert.equal(guestPosts.posts[0].content, '')
  assert.equal(guestPosts.posts[0].images.length, 0)
  assert.equal((await request('/api/gallery', { authenticated: false })).status, 401)
  assert.equal((await request(upload.url, { authenticated: false })).status, 401)
  assert.equal((await request(avatar.avatarUrl, { authenticated: false })).status, 200)
  assert.equal((await request('/api/profile/avatar', { method: 'DELETE' })).status, 200)
  assert.equal((await (await request('/api/site')).json()).user.avatarUrl, null)
  const shellAssets = JSON.parse(readFileSync(path.join(root, 'dist/shell-assets.json'), 'utf8'))
  for (const resource of ['/', '/style.css', '/js/theme.js', '/images/journal-cover.jpg', '/vendor/artplayer.min.js', '/vendor/motion.js', ...shellAssets]) {
    const response = await request(resource, { authenticated: false })
    assert.equal(response.status, 200, resource)
    if (resource.endsWith('.js')) assert.match(response.headers.get('content-type'), /javascript/, resource)
  }
  assert.equal((await request('/app.js')).status, 404, '移除原生应用入口')
  assert.equal((await request('/assets/missing.js')).status, 404, '缺失脚本不能返回 HTML')
  assert.ok(shellAssets.some((name) => /ComposerDialog.*\.js$/.test(name)), '写作懒加载 chunk')
  assert.ok(shellAssets.some((name) => /video-fingerprint-worker.*\.js$/.test(name)), '指纹 Worker')
  const manifest = await (await request('/manifest.webmanifest')).json()
  assert.equal(manifest.theme_color, '#a54363')
  const shell = await (await request('/index.html')).text()
  for (const id of ['root', 'lightboxImg', 'lightboxVideo', 'lightboxLive']) assert.ok(shell.includes(`id="${id}"`), id)
  assert.ok(shell.includes('playsinline'))
  assert.ok(!/autoplay/.test(shell))
  for (const asset of ['lightbox.js', 'media.js', 'inline-video.js']) {
    const body = readFileSync(path.join(root, 'frontend/src/native', asset), 'utf8')
    assert.ok(!/autoplay\s*=/.test(body), `${asset} 不应自行自动播放`)
  }
  const vendorManifest = JSON.parse(readFileSync(path.join(root, 'public/vendor/manifest.json'), 'utf8'))
  for (const vendor of vendorManifest.vendors) {
    const bytes = readFileSync(path.join(root, 'public/vendor', vendor.file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), vendor.sha256, `${vendor.name} 校验和`)
  }
  const sw = readFileSync(path.join(root, 'dist/sw.js'), 'utf8')
  const precached = vm.runInNewContext(`${sw}\nSHELL`, { self: { addEventListener() {} } })
  assert.deepEqual([...precached].sort(), [...shellAssets].sort())
  const chunks = JSON.parse(readFileSync(path.join(root, 'dist/.vite/manifest.json'), 'utf8'))
  const scene = 'src/features/posts/effects/scene.ts'
  assert.ok(chunks[scene]?.isDynamicEntry, '照片特效独立加载')
  assert.ok(!shellAssets.includes('/' + chunks[scene].file), '照片特效入口不能预缓存')
  const shared = new Set()
  const effects = new Set()
  function visit(key, files) {
    const chunk = chunks[key]
    if (files.has(chunk.file)) return
    files.add(chunk.file)
    for (const file of [...(chunk.css || []), ...(chunk.assets || [])]) files.add(file)
    for (const child of chunk.imports || []) visit(child, files)
    for (const child of chunk.dynamicImports || []) visit(child, child === scene ? effects : files)
  }
  visit('index.html', shared)
  assert.ok(effects.has(chunks[scene].file), '相册可以动态进入特效')
  for (const name of readdirSync(path.join(root, 'dist/assets'))) {
    const file = `assets/${name}`
    const onDemand = effects.has(file) && !shared.has(file)
    assert.equal(shellAssets.includes('/' + file), !onDemand, `${name} 应${onDemand ? '按需加载' : '预缓存'}`)
  }
  console.log('通过：登录、图文发布、读取、相册、归档、私密边界、页面资源、灯箱外壳与主题。')
} finally {
  const { stopRuntime } = await import('../server/bootstrap.js')
  await stopRuntime()
  rmSync(dataDir, { recursive: true, force: true })
}
