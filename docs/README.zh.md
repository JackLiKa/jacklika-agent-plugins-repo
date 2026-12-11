# jacklika-agent-plugins-repo 文档

DeepSeek Harness 插件套件的套件级文档。各包的配置参考在各包自己的 `README.md` / `README.zh.md` 中。

## 目录

| 文档 | 主题 |
|---|---|
| [compatibility.md](compatibility.zh.md) | 已验证的 Node、pnpm、Harness、Cordis、Git 版本及实际导入 API |
| [architecture.md](architecture.zh.md) | 三层设计（skill / tool calling / MCP）、vault 布局、写协调链 |
| [governance.md](governance.zh.md) | 长短期记忆的生命周期、保留策略、维护节奏与健康指标 |
| [reference.md](reference.zh.md) | 全部工具目录、工具契约与各插件配置默认值 |
| [usage.md](usage.zh.md) | 把套件装进 dsh profile（registry、私人或本地 checkout）、挂载 skill、工具参考 |
| [mcp-server.md](mcp-server.zh.md) | 运行 `dsh-memory-mcp` 并在 MCP 客户端中挂载 |
| [security.md](security.zh.md) | 数据流、纯本地保证、LLM/embedding 暴露边界 |
| [RELEASING.md](RELEASING.zh.md) | 发布运维手册：九项门禁、打 tag、npm 发布、dist-tag、OIDC 迁移、profile 部署 |
| [adding-plugins.md](adding-plugins.zh.md) | 向本仓库新增插件包的约定 |

## 套件索引

| 套件 | 用途 |
|---|---|
| [memory](../packages/memory/README.zh.md) | 可安裝的 Profile Bundle |
| [tool-memory-filesystem](../packages/tool-memory-filesystem/README.zh.md) | 筆記讀寫、索引、搜尋與歷史 |
| [tool-memory-graph](../packages/tool-memory-graph/README.zh.md) | 連結遍歷、稽核與分頁 |
| [tool-memory-vector](../packages/tool-memory-vector/README.zh.md) | 選用的嵌入與語意搜尋 |
| [memory-scope](../packages/memory-scope/README.zh.md) | 代理寫入命名空間與驗收限制 |
| [memory-queue](../packages/memory-queue/README.zh.md) | 跨程序的逐筆記寫入序列化 |
| [memory-git](../packages/memory-git/README.zh.md) | Vault 本機提交及還原歷史 |
| [memory-curator](../packages/memory-curator/README.zh.md) | 回顧、擷取、修正、封存與壓縮 |
| [memory-anchor](../packages/memory-anchor/README.zh.md) | 選用的會話自動擷取 |
| [memory-mcp](../packages/memory-mcp/README.zh.md) | 獨立的 stdio MCP 服務 |
| [memory-time](../packages/memory-time/README.zh.md) | 共用時間戳格式化 |
| [todo-anchor](../packages/todo-anchor/README.zh.md) | 會話待辦清單提示 |
| [devin-bridge](../packages/devin-bridge/README.zh.md) | 選用的 Devin Connect 提供者 |
| [llm-qoder](../packages/llm-qoder/README.zh.md) | 選用的 Qoder CLI 提供者 |
