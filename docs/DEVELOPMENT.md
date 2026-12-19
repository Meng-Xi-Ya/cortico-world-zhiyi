# 开发和验证

在项目根目录使用 Node.js 24+ 和 npm。离线检查无需安装依赖。`npm run verify` 依次执行语法与自描述检查、隐私扫描、九组离线测试和 npm 包预检。单独运行可用 `npm run check`、`npm run privacy`、`npm test`、`npm run pack:check`。

完整验证另需安装 Coopanion、Edge 及浏览器测试使用的 Playwright。将 COOPANION_APP 指向宿主的 resources/app 目录。以下 PowerShell 命令在开发副本执行，逐项检查退出状态。

```powershell
npm run build
npm run verify
$loader = ([uri](Resolve-Path "$env:COOPANION_APP/node_modules/tsx/dist/loader.mjs").Path).AbsoluteUri
node --import $loader tests/evidence.mjs
node --import $loader tests/integration.mjs
node tests/graph.mjs --browser
node tests/orbit-browser.mjs
node tests/browser.mjs
```

基线记录包括版本、命令、失败用例名、跳过原因。通过数相同也要核对失败名单。CI 使用已提交的前端产物，修改 UI 后本地重建并复核生成差异。
