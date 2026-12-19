# 开发和验证

在项目根目录使用 Node.js 24+ 和 npm。离线检查无需安装依赖。`npm run verify` 依次执行语法与自描述检查、隐私扫描、十组离线测试和 npm 包预检。单独运行可用 `npm run check`、`npm run privacy`、`npm test`、`npm run pack:check`。用 `node tests/similarity.mjs --benchmark` 对照密集模板查重的耗时和候选数量。

完整验证另需安装 Coopanion、Edge 及浏览器测试使用的 Playwright。将 COOPANION_APP 指向宿主的 resources/app 目录。以下 PowerShell 命令在开发副本执行，逐项检查退出状态。

```powershell
npm run build
npm run verify
$loader = ([uri](Resolve-Path "$env:COOPANION_APP/node_modules/tsx/dist/loader.mjs").Path).AbsoluteUri
node --import $loader tests/evidence.mjs
node --import $loader tests/integration.mjs
node tests/graph.mjs --browser
node tests/quality.mjs --browser
node tests/orbit-browser.mjs
node tests/browser.mjs
```

基线记录包括版本、命令、失败用例名、跳过原因。通过数相同也要核对失败名单。CI 使用已提交的前端产物，修改 UI 后本地重建并复核生成差异。

## 本地检索基线（2026-12-20）

在项目根目录运行 `node scripts/benchmark.mjs`。本次使用 Windows、Node.js 26.13.1 和 SQLite 内存库，按默认配置轮流查询四个模拟主题。每档预热 4 次，计时 40 次，单位为毫秒。

| 记忆条数 | 排版前中位数 | 排版后中位数 | 排版前 P95 | 排版后 P95 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 0.47 | 0.49 | 0.64 | 0.67 |
| 1,000 | 4.09 | 4.06 | 4.92 | 4.46 |
| 5,000 | 21.08 | 19.38 | 24.94 | 20.14 |
| 10,000 | 41.43 | 42.27 | 48.00 | 55.54 |

每版各跑一轮，结果仅供后续复测参考。评估性能变化时应在同一环境重复多轮。该测试未覆盖磁盘读写、外部模型和界面渲染。
