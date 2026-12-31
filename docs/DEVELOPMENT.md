# 开发和验证

在项目根目录使用 Node.js 24+ 和 npm。离线检查无需安装依赖，入口为 `npm run verify`：当前依次执行语法与 `describe.json` 自描述检查（`npm run check`）、隐私扫描（`npm run privacy`）、离线测试（`npm test`）和 npm 包预检（`npm run pack:check`）。`npm test` 运行 `package.json` 中列出的全部离线测试文件，包含星座分布、轨道容量和自转断言，不需要宿主、浏览器或网络。CI（`.github/workflows/ci.yml`）在 Node.js 24 上只运行 `npm run verify`。用 `node tests/similarity.mjs --benchmark` 对照密集模板查重的耗时和候选数量。

完整验证另需本机安装 Coopanion、Microsoft Edge 及 `playwright-core`。将 `COOPANION_APP` 指向宿主的 `resources/app` 目录；`npm run build` 通过宿主的 esbuild 生成 `dist/webui.js`、`dist/webui.css` 和 `describe.json`（会更新已提交产物，执行前先核对工作区差异）。浏览器测试直接以模块名导入 `playwright-core`，本仓不声明该依赖，需把它安装到本仓或上层目录的 `node_modules`（例如在本仓执行 `npm install --no-save --no-package-lock playwright-core`，不会改动 `package.json` 或锁文件）。以下 PowerShell 命令在开发副本执行，逐项检查退出状态。

```powershell
$env:COOPANION_APP = 'C:\path\to\Coopanion\resources\app'
npm run build
npm run verify
$loader = ([uri](Resolve-Path "$env:COOPANION_APP/node_modules/tsx/dist/loader.mjs").Path).AbsoluteUri
node --import $loader tests/evidence.mjs
node --import $loader tests/integration.mjs
$env:ZHIYI_TEST_UPGRADE_HOST = '1'
node --import $loader --test --test-isolation=none tests/upgrade.mjs
$env:ZHIYI_TEST_HOST = '1'
node --import $loader --test --test-isolation=none tests/reminders.mjs
node tests/features-browser.mjs
node tests/settings-browser.mjs
node tests/model-layout-browser.mjs
node scripts/bench-review.mjs
node tests/browser.mjs
node tests/graph.mjs --browser
node tests/quality.mjs --browser
node tests/orbit-browser.mjs
node tests/tune.mjs --browser
Remove-Item Env:ZHIYI_TEST_UPGRADE_HOST, Env:ZHIYI_TEST_HOST -ErrorAction SilentlyContinue
```

`tests/upgrade.mjs` 和 `tests/reminders.mjs` 的宿主用例分别由 `ZHIYI_TEST_UPGRADE_HOST=1`、`ZHIYI_TEST_HOST=1` 开启；不设置时，两者的离线用例已包含在 `npm test` 中。`tests/browser.mjs`、`tests/orbit-browser.mjs` 与 `tests/tune.mjs --browser` 读取已构建的 `dist/webui.js` 和 `dist/webui.css`，须先构建；`tests/features-browser.mjs`、`tests/graph.mjs --browser` 和 `tests/quality.mjs --browser` 通过 `tests/source-page.mjs` 直接加载 `ui/` 源码，不需要构建。`tests/features-browser.mjs` 和 `tests/orbit-browser.mjs` 无需（也不解析）`--browser`，始终运行浏览器检查。`tests/tune.mjs --browser` 默认 70 条，可用 `STARS` 调整规模。

`npm test` 已包含星座分布、轨道容量和自转断言（`tests/tune.mjs` 的默认 70 条纯逻辑部分）。另用 `70,120,200 | ForEach-Object { $env:STARS=$_; node tests/tune.mjs }` 分档复查，结束后清除 STARS 环境变量；密集星图的浏览器检查需先构建，再运行 `$env:STARS='120'; node tests/tune.mjs --browser`（需 Edge 与 `playwright-core`）。跨时区测试须验证编辑前后原时间戳一致。

补录查询 `find_existing` 续页须保持条件并传 snapshot 和 offset；撤销读写授权后旧请求不能因重新授权而复活。模型和候选确认按记忆对排重，人工详情按方向和类型排重。备份不含提醒计划和提醒日志，恢复或清空后均不可找回。

基线记录包括版本、命令、失败用例名、跳过原因。通过数相同也要核对失败名单。CI 使用已提交的前端产物。构建会记录 `scripts/ui-build.json`，检查时核对所有实际打包输入、构建脚本、JS/CSS 指纹和六个面板的顺序及挂载入口。不要手改指纹。密集星图用 70、120、200 三档验证常驻标题、事件线和拖回最新端后的实际位移。运动时各档均以 30 帧/秒为目标，鼠标靠近时继续运动，星点边缘外 80 屏幕像素内最多预览 5 个完整标题。检查点击打开详情暂停、关闭恢复、键盘焦点、拖动、后台暂停和卸载。减少动态效果和静态模式保持静止。浏览器实测分别记录 SVG 更新率、帧间隔 P95、长任务、主线程忙碌占比和堆用量。

0.1.x 旧库迁移由正式版 0.2.4 完成。用临时库核对仅有旧库、迁移仍待完成时启动受阻，且不创建空库、不持久化新装授权。已有完整 0.2.x 库与旧目录共存时只使用当前库。验证旧版备份恢复、权限开关、修改设置后连续两次重启。

`node --expose-gc scripts/bench-write.mjs` 使用四档合成内存库，测单次新增及连续整理 16 条（测试将单批新增上限设为 16）。`--long` 加长背景正文；将 `ZHIYI_BENCH_ROOT` 指向旧版并加 `--lookup` 可测逐条显式 `find_existing` 后再写的对照，去掉该选项是旧版不查相似项直接写。计时不包括模型推理；内存为工具返回时的 JS 堆增量采样，不是进程峰值。`node scripts/bench-write-quality.mjs` 比较单次、批次和三字全文预筛选，记录误报与漏报。数据库变更后，确认请求须重校验候选、主条、原话与任务；撤权再恢复不复用旧确认。

检索、推荐与界面基准均使用合成数据。`node tests/recall-benchmark.mjs` 可用 `ZHIYI_BENCH_ROOT` 指定另一个源码根，比较命中指纹与耗时。`ZHIYI_BENCH_MODE` 可选 `local`、`hybrid` 或索引已齐全且自动补齐开启的 `auto`，`ZHIYI_BENCH_SIZE` 限定单档条数。`node scripts/bench-relations.mjs --quality-only` 对照标注样本，去掉该参数可测多档规模（可用 `--sizes=`、`--samples=` 调整）。设置上述变量时会先测试基线。`node scripts/bench-ui.mjs` 测已构建页面，可用 `--project` 切换副本、`--playwright`（或环境变量 `ZHIYI_PLAYWRIGHT`）指定 `playwright-core` 的所在目录或入口文件，`--source` 改测 `ui/` 源码。不同基准的语料、向量维度、预热次数不同，不混比。

写入基准加 `--numbers` 额外写入 8 条同模板、不同数字的记录，可与 `--long` 合用。该模式的调用数和扫描次数包含额外写入，不能直接和默认模式对比。质量基准另覆盖 20,000 条和 4,000,000 UTF-16 码元索引边界；摘录用例只记录当前行为，不代表已决定将摘录判为重复。

## 本地检索基线（2026-12-20）

在项目根目录运行 `node scripts/benchmark.mjs`。本次使用 Windows、Node.js 26.13.1 和 SQLite 内存库，按默认配置轮流查询四个模拟主题。每档预热 4 次，计时 40 次，单位为毫秒。

| 记忆条数 | 排版前中位数 | 排版后中位数 | 排版前 P95 | 排版后 P95 |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 0.47 | 0.49 | 0.64 | 0.67 |
| 1,000 | 4.09 | 4.06 | 4.92 | 4.46 |
| 5,000 | 21.08 | 19.38 | 24.94 | 20.14 |
| 10,000 | 41.43 | 42.27 | 48.00 | 55.54 |

每版各跑一轮，结果仅供后续复测参考。评估性能变化时应在同一环境重复多轮。该测试未覆盖磁盘读写、外部模型和界面渲染。
