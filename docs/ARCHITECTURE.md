# 模块地图

| 入口 | 责任与检查点 |
| --- | --- |
| src/index.js、config.js、permissions.js | World 生命周期、面板调用、配置校验与授权 |
| src/tools.js、ENV_PROMPT.md | 工具契约、可信来源、原话证据和模型指引 |
| src/store.js、migration.js、quality.js | SQLite 持久化、旧库快照、归并和撤销 |
| src/similarity.js | 质量检查、待整理清单与反思工具共用文本采样、评分和冲突判断。扫描范围由入口决定，分页只限制返回量 |
| src/scan.js | 分批执行查重，以记忆和关联的摘要校验续页和异步结果。排除查询日志、召回计数及连续衰减值 |
| src/recall.js、rerank.js、jobs.js | 检索、外部服务和调度。网络返回和延迟投递时复核权限及候选状态 |
| src/time.js | 北京时间的每日额度、调度、备份和相对日期边界 |
| ui/dom.js、labels.js | 公共控件、安全文本渲染和显示名称。可写状态与关系由后端单独校验 |
| ui/library.js、motion.js、quality.js、admin.js | 记忆库与档案、星图动效、质量、管理及迁移异常提示 |
| build.mjs | 将 UI 打包到 dist，按工具声明与提示词生成 describe.json |

新增表时逐项核对清空、导入、导出、历史版本与索引失效路径。旧库迁移不得覆盖已有目标。
