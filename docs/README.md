# jacklika-agent-plugins-repo documentation

Suite-level documentation for the DeepSeek Harness plugin collection. Per-package configuration references live in each package's own `README.md` / `README.zh.md`.

## Contents

| Document | Topic |
|---|---|
| [compatibility.md](compatibility.md) | Verified Node, pnpm, Harness, Cordis, and Git versions plus imported APIs |
| [architecture.md](architecture.md) | The three-layer design (skill / tool calling / MCP), vault layout, and the write-coordination chain |
| [governance.md](governance.md) | Two-tier memory lifecycle, retention policy, maintenance cadence, and health metrics |
| [reference.md](reference.md) | Complete tool catalog, tool contracts, and configuration defaults for every plugin |
| [usage.md](usage.md) | Installing the suite into a dsh profile (registry, private, or local checkout), mounting skills, tool reference |
| [mcp-server.md](mcp-server.md) | Running `dsh-memory-mcp` and mounting it in MCP clients |
| [security.md](security.md) | Data flows, local-only guarantees, LLM/embedding exposure boundaries |
| [RELEASING.md](RELEASING.md) | Release runbook: nine gates, tagging, npm publish, dist-tags, OIDC migration, profile deployment |
| [adding-plugins.md](adding-plugins.md) | Conventions for adding new plugin packages to this repository |

## Package index

| Package | Purpose |
|---|---|
| [memory](../packages/memory/README.md) | The installable profile bundle |
| [tool-memory-filesystem](../packages/tool-memory-filesystem/README.md) | Note reads, writes, indexing, search, and history |
| [tool-memory-graph](../packages/tool-memory-graph/README.md) | Link traversal, audit, and pagination |
| [tool-memory-vector](../packages/tool-memory-vector/README.md) | Optional embeddings and semantic search |
| [memory-scope](../packages/memory-scope/README.md) | Per-agent write namespaces and acceptance guards |
| [memory-queue](../packages/memory-queue/README.md) | Per-note serialization across processes |
| [memory-git](../packages/memory-git/README.md) | Local Vault commits and restore history |
| [memory-curator](../packages/memory-curator/README.md) | Recall, capture, corrections, archival, and compaction |
| [memory-anchor](../packages/memory-anchor/README.md) | Optional session auto-capture |
| [memory-mcp](../packages/memory-mcp/README.md) | Standalone stdio MCP service |
| [memory-time](../packages/memory-time/README.md) | Shared timestamp formatter |
| [todo-anchor](../packages/todo-anchor/README.md) | Session to-do anchoring |
| [devin-bridge](../packages/devin-bridge/README.md) | Optional Devin Connect provider |
| [llm-qoder](../packages/llm-qoder/README.md) | Optional Qoder CLI provider |
