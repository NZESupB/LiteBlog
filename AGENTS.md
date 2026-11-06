# AGENTS.md

## 项目验证要求
本项目为 Node/Hono 后端 + React/TypeScript/Vite 前端。任何代码变更提交前必须通过以下本地检查:

1. `npm run check` 退出码为 0(依次包含自有 JS 语法、TypeScript、ESLint、Prettier、Vite 构建、`npm test` 的六项 Node 回归与 Vitest 单元测试)。
2. 前端或接口改动再跑 `npm run test:e2e`(Playwright,使用生产构建与隔离数据目录)。
3. `npm start` 能正常启动,无报错日志;对改动涉及的 API 用 `curl` 做冒烟验证(登录、发布、读取至少各一次)。
4. 前端改动需在浏览器实际打开页面确认渲染与交互正常。

临时测试脚本在验证完成后必须删除,不得残留在仓库中;正式回归放在 `tests/` 并纳入上述命令。

## 技术约束
- 生产依赖只允许 `hono` 与 `@hono/node-server`,新增生产依赖前必须先与用户确认;开发、构建与测试依赖经用户批准后由 `package-lock.json` 锁定版本。
- SQLite 一律使用 Node 内置 `node:sqlite`,禁止引入 better-sqlite3 等原生依赖。
- 所有持久化数据(数据库、上传文件)只能写入 `data/` 目录。
- 前端由 Vite 构建到 `dist/`,由 Hono 同源提供;普通浏览器库经锁文件打包,只有 Motion、ArtPlayer、heic2any 保留 `public/vendor/` 本地分发并在 `public/vendor/manifest.json` 记录版本与哈希,禁止使用 CDN。
