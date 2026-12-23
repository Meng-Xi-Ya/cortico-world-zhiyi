# 模块地图

| 入口 | 责任与检查点 |
| --- | --- |
| src/index.js、config.js、permissions.js | World 生命周期、面板调用、配置校验与授权 |
| src/tools.js、evidence.js、trust.js、ENV_PROMPT.md | 工具契约、原话核对、可信度标签和模型指引。trust.js 为面板与工具共用的纯函数 |
| src/events.js、relations.js | 跨主体同事件整合与撤销、按线索推荐候选。推荐不新建向量，不自动改库 |
| src/store.js、migration.js、quality.js | SQLite 持久化、旧库快照、归并和撤销 |
| src/similarity.js | 质量检查、待整理清单与反思工具共用文本采样、评分和冲突判断。扫描范围由入口决定，分页只限制返回量 |
| src/scan.js | 分批执行查重，以记忆和关联的摘要校验续页和异步结果。排除查询日志、召回计数及连续衰减值 |
| src/recall.js、query.js、ranking.js、vectors.js、rerank.js | 检索编排、查询解析、本地排序、向量处理、重排。网络返回后重新核对权限和候选快照 |
| src/jobs.js、reminders.js、logs.js | 整理、回忆、提醒投递和日志。清空日志不能删除提醒计划或重置额度 |
| src/time.js | 北京时间的每日额度、调度、备份和相对日期边界 |
| ui/dom.js、labels.js | 公共控件、安全文本渲染和显示名称。可写状态与关系由后端单独校验 |
| ui/library.js、organize.js、graph-layout.js、motion.js | 记忆库与档案、整理入口、星图布局及动效 |
| ui/quality.js、memory-detail.js、library-controls.js | 质量检查、两处共用的详情与纠正、表单及弹层 |
| ui/admin.js、log-view.js | 设置、升级异常说明、操作日志及重排诊断 |
| build.mjs | 将 UI 打包到 dist，按工具声明与提示词生成 describe.json |

新增表时逐项核对清空、导入、导出、历史版本与索引失效路径。旧库迁移不得覆盖已有目标。

宿主会在创建 World 前合并默认字段。`hostDefaults()` 只声明启用状态，`prepareSettings()` 在建库前区分首次激活与升级，识别不清时不补开权限。运行中的生效值以 `world.cfg` 为准，而不是宿主尚未完成磁盘写入的配置对象。
