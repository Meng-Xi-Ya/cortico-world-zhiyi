# 织忆开发入口

先读[项目地图](docs/ARCHITECTURE.md)、[编码规范](docs/CODING-STANDARDS.md)及[开发指南](docs/DEVELOPMENT.md)。本仓可独立使用。

- 保持零外部运行时依赖，保留 `zhiyi`、`zhiyi.`、五个 `public_memory_*` 工具、`shiyi-2` 备份及 `shiyi-public:${scope}:v1:` 浏览器键。
- 默认关闭主动能力。保留原话校验、权限复核和异步结果失效检查。使用临时库，不修改宿主源码或日用数据。
- 先记录基线。并行任务明确可写路径和接口，指定一人负责共享入口、生成文件和最终回归。禁止削弱断言。
- 交付前查阅[隐私要求](docs/PRIVACY.md)和[发布流程](docs/RELEASE.md)。本地验证不包含推送、发布、部署或重启，执行这些操作须有相应授权。
