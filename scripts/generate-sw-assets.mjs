import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
const root = new URL('../dist/', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('.vite/manifest.json', root), 'utf8'))
const scene = 'src/features/posts/effects/scene.ts'
if (!manifest[scene]?.isDynamicEntry) throw new Error('照片特效须保留独立的动态入口')

// 从普通入口再次遍历，保留与特效共享的脚本、样式和静态资源。
function collectFiles(entries, skip) {
  const files = new Set()
  const pending = new Set(entries)
  for (const key of pending) {
    if (key === skip) continue
    const { file, css = [], assets = [], imports = [], dynamicImports = [] } = manifest[key]
    for (const name of [file, ...css, ...assets]) files.add(name)
    for (const dependency of [...imports, ...dynamicImports]) pending.add(dependency)
  }
  return files
}
const entries = Object.keys(manifest).filter((key) => manifest[key].isEntry)
const onDemand = collectFiles([scene]).difference(collectFiles(entries, scene))
const assets = []
async function walk(relative = '') {
  for (const entry of await readdir(new URL(relative, root), { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name)
    if (entry.isDirectory()) {
      if (!name.startsWith('.')) await walk(name + '/')
    } else if (/\.(?:html|css|js|png|jpg|jpeg|svg|webp|woff2?)$/.test(name) && name !== 'sw.js') {
      if (!onDemand.has(name)) assets.push('/' + name)
    }
  }
}
await walk()
assets.sort()
const hash = createHash('sha256')
for (const asset of assets)
  hash
    .update(asset)
    .update('\0')
    .update(await readFile(new URL('.' + asset, root)))
const template = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8')
hash.update(template)
if (!template.includes('/* BUILD_CACHE */') || !template.includes('/* BUILD_SHELL */'))
  throw new Error('SW 模板缺少构建占位符')
const result = template
  .replace(
    /\/\* BUILD_CACHE \*\/ 'couple-blog-shell-development'/,
    JSON.stringify(`couple-blog-shell-${hash.digest('hex').slice(0, 16)}`),
  )
  .replace('/* BUILD_SHELL */ []', JSON.stringify(assets))
await writeFile(new URL('sw.js', root), result)
await writeFile(new URL('shell-assets.json', root), JSON.stringify(assets, null, 2) + '\n')
console.log(`离线壳已生成：${assets.length} 项，照片特效的 ${onDemand.size} 项专用资源按需加载。`)
