# 架构

记忆套件是分层设计：每层解决不同的失效模式，所有层汇聚到同一个本地 Markdown vault。

```
Skill          skills/memory-vault          — 教模型何时/如何使用记忆
  ↓
Tool calling   @jacklika/dsh-tool-memory-*  — dsh 原生工具
               @jacklika/dsh-memory-*       — 写协调（scope/queue/git）
  ↓
MCP            @jacklika/dsh-memory-mcp     — 面向非 dsh 客户端的 stdio server
  ↓
Vault          <workspace>/.plugins/memory/     — Obsidian 兼容的 Markdown 笔记
```

## 能力分层

Bundle 把默认路径收敛到一组，同时保留全部能力：

| 层 | 默认 Bundle | 显式启用 |
|---|---|---|
| 核心读写 | filesystem、curator、queue、git、scope | 由 Bundle patch 配置 |
| 图 | `wiki_graph`，带关键词边稀疏化默认值 | 通过 `advancedTools` 启用 `wiki_graph_audit` 与 `wiki_graph_page` |
| 管理工具组 | 关闭 | 在 filesystem 行通过 `advancedTools` 启用 `wiki_index` |
| 检索增强 | vector 包已安装但禁用 | 配置 embeddings 端点 |
| 外部协议 | 关闭 | `memory-mcp` 包 |
| 会话回放 | 关闭 | `memory-anchor` 包 |
| Provider 适配器 | 关闭 | `devin-bridge` 与 `llm-qoder` 包 |

`advancedTools` 是包级开关，不是删除能力：开启后恢复管理工具，核心工具 schema 保持不变。

`pnpm bench:tools` 会启动随附 Bundle，测量模型可见 schema 的序列化大小。2026-12-31 基线为：默认 12 个工具 / 15,165 字节；高级 15 个工具 / 18,111 字节。这些数字衡量的是工具面大小；选出正确工具还取决于具体 provider 的选择行为，需要 provider 级模型运行。

## Vault

- 默认位置：`<session cwd>/.plugins/memory/`——按工作区隔离，与代码同处。`DSH_MEMORY_VAULT` 可一次性覆盖所有记忆行的默认位置，用于共享或跨项目 Vault；显式的非默认 `vaultRoot` 仍优先。
- 笔记是普通 Markdown，可选 `---` YAML frontmatter 和 `[[wiki 链接]]`。
- `agents/<key>/` 是各 agent 的命名空间（写入由 `memory-scope` 自动重写）；`shared/` 是公共策展区。
- curator 的 `categories` 会按标签把共享捕获路由进 `shared/notes/<category>/`；高级工具 `wiki_index` 以只读方式报告由此形成的目录与标签分组。

所有存入 Vault、给人看的时间戳都使用同一显式本地偏移，默认 **Asia/Shanghai（`+08:00`）**。部署需要其他本地时钟时，把 `DSH_MEMORY_TIMEZONE` 设为另一个 IANA 时区。统一配置的时区保证笔记 frontmatter 的 `created`、append 标题、MCP 输出与审计记录一致。

## 运行态身份与验收边界

`memory_runtime_info` 是验收夹具的写入门禁。它把实际加载的 filesystem 包证据绑定到调用会话 cwd 及该次调用解析出的 Vault 根目录；随附 Bundle 还会通过插件配置提供自身名称和版本。调用方传入绝对路径 `expectedCwd` 与 `expectedVaultRoot`；正式部署验收还要把安装包目录作为 `expectedModuleRoot` 传入。模块必须同时通过词法与 realpath 包含检查，保持在该根目录内。只有所有已提供的权威期望都匹配时 `preflight.safeToWrite` 才为 true。返回指纹覆盖运行态身份、Profile 提示、工作区和 Vault 状态，使报告可以标识自己实际测试的实例。

该证明刻意采用分层语义，而不是笼统的部署 PASS。Profile 名称是非权威环境提示且可能不可用；期望提示不可用时进入 `warnings`，存在但相互矛盾时才成为 mismatch。包发布、锁文件/冻结安装策略、宿主进程来源、运行态行为与数据安全检查仍是相互独立的门禁。功能验收报告必须分别保留这些状态，不能用其中一项推断另一项。

## 图谱可观测性与归档

`wiki_graph` 在构建节点、解析 `[[link]]` 目标和生成关键词边**之前**排除 `excludeDirs`（默认 `['archive']`）。仅指向已归档目标的链接变为不可解析，不会重定向到 `archive/`。归档 id 仍可由 `wiki_read` 直接读取；以存在但被排除的笔记为图谱中心会得到可区分的排除错误。返回的 `excludedDirs` 表示配置策略，而不是被排除笔记的数量。

`wiki_graph` 除既有的 `truncated`/`edgesTruncated` 外还返回 `nodesTotal`/`nodesReturned` 和 `edgesTotal`/`edgesReturned`/`edgesDropped`。`edgesTotal` 是**已返回节点之间**边上限应用前的边数；被节点上限裁掉的节点所关联的边不计入其中。仅当 `truncated:false` **且** `edgesTruncated:false` 时，返回图谱才可视为穷尽。单次 `maxNodes`/`maxEdges` 覆盖可提高验收预算，但受配置 `maxNodesLimit`/`maxEdgesLimit` 钳制；`effectiveMaxNodes`/`effectiveMaxEdges` 明确返回实际生效上限。提高预算需防止工具响应过大。

全库归档隔离验收应开启 `advancedTools` 并使用 `wiki_graph_audit()`：它在输出截断之前检查索引及边端点，返回 `archiveExcluded`、`complete`、`scanStable`、`skippedEntries` 与内容指纹。`complete:false` 不能作为隔离证据。若要逐页读取完整节点/边列表而不放大单次模型响应，可调用 `wiki_graph_page(kind:'nodes'|'edges', pageSize, cursor?)`。分页顺序确定、每次响应有上限；每页重建并复核 Vault，指纹过期会拒绝而非静默混合版本。这是乐观一致性，不是针对外部写入的原子快照；超大图可能超过服务端工作量上限。

## 写协调链（tool-calling 路径）

```
wiki_write("notes/x.md")
  → memory-scope   把 id 重写为 agents/<key>/notes/x.md（结构性防冲突；
                   shared/ 直通，role: curator 旁路）
  → memory-queue   FIFO lane + 可选跨进程 mkdir 锁 + 心跳判活
  → memory-git     把笔记提交进 vault 自己的 git 仓库（prefixes: ['shared/', 'agents/']）
  → wiki_write     baseVersion 乐观并发校验 + 临时文件原子 rename
```

每层都是独立的 opt-in `tools/execute` waterfall 装饰器；`wiki_write` 本体零修改。挂载顺序即加载顺序。

## MCP 路径

`dsh-memory-mcp` 是独立 Node stdio server，实现共享核心工具（搜索为简化 AND 匹配），外加 `memory_capture`、`memory_correct`、`memory_forget` 与 `note:///` resources。单个 server 进程串行化自己的写——即单写者部署形态。注意事项（详见 [security.md](security.zh.md)）：

- 串行化按进程生效；多个独立 MCP 进程和直接文件写不在覆盖范围——`baseVersion` 与原子 rename 仍是兜底。
- MCP 来源的写不产生 git commit；`memory-git` 只在 dsh tool-calling 路径上运行。

