# 开发和验证

在项目根目录使用 Node.js 24+ 和 npm。离线检查无需安装依赖。`npm run verify` 依次执行语法与自描述检查、隐私扫描、离线测试和 npm 包预检。单独运行可用 `npm run check`、`npm run privacy`、`npm test`、`npm run pack:check`。用 `node tests/similarity.mjs --benchmark` 对照密集模板查重的耗时和候选数量。

完整验证另需安装 Coopanion、Edge 及浏览器测试使用的 Playwright。将 COOPANION_APP 指向宿主的 resources/app 目录。以下 PowerShell 命令在开发副本执行，逐项检查退出状态。

```powershell
npm run build
npm run verify
$loader = ([uri](Resolve-Path "$env:COOPANION_APP/node_modules/tsx/dist/loader.mjs").Path).AbsoluteUri
node --import $loader tests/evidence.mjs
node --import $loader tests/integration.mjs
$env:ZHIYI_TEST_UPGRADE_HOST = '1'
node --import $loader --test --test-isolation=none tests/upgrade.mjs
node tests/features-browser.mjs --browser
node tests/graph.mjs --browser
node tests/quality.mjs --browser
node tests/orbit-browser.mjs
node tests/tune.mjs --browser
node tests/browser.mjs
```

`npm test` 已包含星座分布、轨道容量和自转断言。另用 `70,120,200 | ForEach-Object { $env:STARS=$_; node tests/tune.mjs }` 分档复查，结束后清除 STARS 环境变量。跨时区测试须验证编辑前后原时间戳一致。

补录查询 `find_existing` 续页须保持条件并传 snapshot 和 offset；撤销读写授权后旧请求不能因重新授权而复活。模型和候选确认按记忆对排重，人工详情按方向和类型排重。备份不含提醒计划和提醒日志，恢复或清空后均不可找回。

基线记录包括版本、命令、失败用例名、跳过原因。通过数相同也要核对失败名单。CI 使用已提交的前端产物，修改 UI 后本地重建并复核生成差异。

检索、推荐与界面基准均使用合成数据。`node tests/recall-benchmark.mjs` 可用 `ZHIYI_BENCH_ROOT` 指定另一个源码根，比较命中指纹与耗时。`node scripts/bench-relations.mjs --quality-only` 对照标注样本，去掉该参数可测多档规模；设置上述变量时会先测试基线。`node scripts/bench-ui.mjs` 测已构建页面，可用 `--project` 切换副本、`--playwright` 指定测试工具目录。不同基准的语料、向量维度、预热次数不同，不混比。

## 本地检索基线（2026-12-20）

在项目根目录运行 `node scripts/benchmark.mjs`。本次使用 Windows、Node.js 26.13.1 和 SQLite 内存库，按默认配置轮流查询四个模拟主题。每档预热 4 次，计时 40 次，单位为毫秒。

| 记忆条数 | 排版前中位数 | 排版后中位数 | 排版前 P95 | 排版后 P95 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 0.47 | 0.49 | 0.64 | 0.67 |
| 1,000 | 4.09 | 4.06 | 4.92 | 4.46 |
| 5,000 | 21.08 | 19.38 | 24.94 | 20.14 |
| 10,000 | 41.43 | 42.27 | 48.00 | 55.54 |

每版各跑一轮，结果仅供后续复测参考。评估性能变化时应在同一环境重复多轮。该测试未覆盖磁盘读写、外部模型和界面渲染。
