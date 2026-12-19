# 参与织忆开发

阅读[开发入口](AGENTS.md)。从最新 main 建立单主题短分支，例如 `fix/search-ime`。使用 `feat`、`fix`、`refactor`、`docs`、`test` 或 `ci` 前缀，提交示例为 `fix(search): 保留输入法组词状态`。格式化与逻辑变更拆开。

提交前运行 `npm run verify` 和 `git diff --check`。按[开发指南](docs/DEVELOPMENT.md)补充相应宿主或浏览器验证。在 PR 中写明删改、兼容性、失败项及回退方法。仅用合成资料复现问题，涉及隐私时不要公开原始材料。
