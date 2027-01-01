# 模块地图

`src/jobs.js` 协调整理和反思互斥执行。反思单独保存进度和每日用量，`src/reflection.js` 按北京时间筛选材料。`src/relations.js` 分批比较整理话题与旧记忆，`src/tools.js` 复核任务、原话与两端版本。`src/store.js` 记录连线来源和原因，手动解除整理连线时忽略该配对。

| 入口 | 责任与检查点 |
| --- | --- |
| src/index.js、config.js、permissions.js | World 生命周期、面板调用、配置校验与授权 |
| src/tools.js、evidence.js、trust.js、ENV_PROMPT.md | 工具契约、原话核对、可信度标签和模型指引。trust.js 为面板与工具共用的纯函数 |
| src/events.js、relations.js | 跨主体同事件整合与撤销、按线索推荐候选。推荐不新建向量，不自动改库 |
| src/store.js、migration.js、quality.js | SQLite 持久化、启动前兼容性检查、归并和撤销 |
| src/similarity.js | 质量检查、待整理清单与反思工具共用文本采样、评分和冲突判断。扫描范围由入口决定，分页只限制返回量 |
| src/write-check.js | 模型新增的本地查重。先查规范化正文，再按同主体、类型、日期与冲突规则筛选。批次仅复用有限的规范化正文；编辑、删除、其他连接提交使缓存失效，结束或取消时释放。确认只保存有时限的摘要和回执，不持久化 |
| src/scan.js | 分批执行查重，以记忆和关联的摘要校验续页和异步结果。排除查询日志、召回计数及连续衰减值 |
| src/recall.js、query.js、ranking.js、vectors.js、rerank.js | 检索编排、查询解析、本地排序、向量处理、重排。网络返回后重新核对权限和候选快照 |
| src/async.js | 向量和重排请求的取消与监听器释放；向量输入、指纹和字节解码由 vectors.js 统一提供 |
| src/jobs.js、reminders.js、logs.js | 整理、回忆、提醒投递和日志。清空日志不能删除提醒计划或重置额度 |
| src/reflection-history.js | 统一反思总结的迁移、读写和清空。未匹配的旧总结不挂到其他任务，下一次完成或清空日志时移除。任务进度、总结和完成日志在同一事务提交 |
| src/link-check.js | 本地保存和外部预览共用配对与证据复核。本地路径在写入事务内复核，只有预览入口可发起模型请求。向量点积复用 vectors.js，归一化和异常处理由调用方决定 |
| src/time.js | 北京时间的每日额度、调度、备份和相对日期边界 |
| ui/dom.js、labels.js | 公共控件、安全文本渲染和显示名称。可写状态与关系由后端单独校验 |
| ui/library.js、library-shared.js、organize.js、owner.js、avatar.js | 记忆库入口、设备偏好与本地搜索、整理入口、档案及本地头像 |
| ui/constellation.js、graph-layout.js、motion.js | 星图交互与临时归属线、星座布局、轨道投影与限帧。归属查看不写入事件关系，也不随视角保存 |
| ui/quality.js、memory-detail.js、library-controls.js | 质量检查、两处共用的详情与纠正、表单及弹层 |
| ui/admin.js、settings-form.js、model-settings.js、key-card.js、data-management.js、log-view.js | 设置入口、跨页保存队列、模型配置、密钥绑定、数据管理、操作日志及重排诊断 |
| build.mjs | 将 UI 打包到 dist，记录 scripts/ui-build.json 输入和产物指纹，按工具声明与提示词生成 describe.json |

新增表时逐项核对清空、导入、导出、历史版本与索引失效路径。仅存早期库或迁移未完成时，启动前提示先用 0.2.4 过渡，保留现有库与配置。

同一 Store 上有读取权限的模型新增和补录先捕获证据，再依次查重、复核和提交。等待不持有 SQLite 写锁。精确索引仍兼容旧库，命中后复核原文数字与冲突；仅凭去标点后的相等不能判重。`commitWrite` 在同一事务内复核扫描版本、检查额度、写记忆、写额度流水及整理用量，提交成功才更新内存计数和确认回执。外部编辑、撤权或任务失效不得自动重试。

宿主会在创建 World 前合并默认字段。`hostDefaults()` 只声明启用状态，`prepareSettings()` 在建库前区分首次激活与升级，识别不清时不补开权限。运行中的生效值以 `world.cfg` 为准，而不是宿主尚未完成磁盘写入的配置对象。
