# 雅思训练前端

Vue 3、Vite 和 TypeScript 源码。Mac 构建脚本会将生产产物放入应用的 `ui/`，由 Electron 默认加载。

```bash
npm ci
npm run typecheck
npm run build
```

单独构建产物在 `dist/`。完整的桌面功能由应用本地后端和 preload 提供。`tools/mock-bank.mjs` 可用于本地开发，测试内容应为自编或有权分发的数据。
