# 参考手册

`@jacklika` 记忆套件的完整工具与配置参考。各包 README 解释行为与边界；本页是回答「用哪个工具、哪个选项、默认值是什么」的索引。

## 工具目录

| 工具 | 包 | 写入 | 用途 |
|---|---|---|---|
| `memory_runtime_info` | `tool-memory-filesystem` | 否 | 运行态身份、解析后的 Vault、写入预检 |
| `wiki_read` | `tool-memory-filesystem` | 否 | 读取单篇笔记并跟随 `[[links]]` |
| `wiki_search` | `tool-memory-filesystem` | 否 | 词法搜索，可选融合语义结果 |
| `wiki_index` | `tool-memory-filesystem` | 否 | 按目录与 frontmatter 标签分组 |
| `wiki_write` | `tool-memory-filesystem` | 是 | 创建、追加或覆盖笔记 |
| `wiki_history` | `tool-memory-filesystem` | 否 | 单篇笔记的 git 历史 |
| `wiki_restore` | `tool-memory-filesystem` | 是 | 把笔记前滚到更早的提交 |
| `wiki_graph` | `tool-memory-graph` | 否 | 链接与关键词图，全库或子图 |
| `wiki_graph_audit` | `tool-memory-graph` | 否 | 归档/排除隔离审计 |
| `wiki_graph_page` | `tool-memory-graph` | 否 | 快照校验的节点/边分页 |
| `wiki_semantic_search` | `tool-memory-vector` | 否 | 嵌入搜索（vector 包默认禁用） |
| `memory_recall` | `memory-curator` | 否 | 召回既有笔记，隐藏自动捕获噪声 |
| `memory_capture` | `memory-curator` | 是 | 捕获结论，带冲突检测 |
| `memory_correct` | `memory-curator` | 是 | 按当前版本替换一篇笔记 |
| `memory_forget` | `tool-memory-filesystem` | 是 | 把一篇笔记归档到 `archive/` |
| `memory_compact` | `memory-curator` | 是 | 归档旧捕获或过期无入链笔记 |

`wiki_index`、`wiki_graph_audit` 与 `wiki_graph_page` 是管理工具：只有在 `tool-memory-filesystem` 或 `tool-memory-graph` 上设置 `advancedTools: true` 才会注册。默认 Bundle 保留这些包与能力，但不把对应 schema 放进模型请求。

## 工具契约

### 运行态身份

`memory_runtime_info(expectedCwd?, expectedVaultRoot?, expectedModuleRoot?, expectedProfile?)` 返回 `{ schemaVersion, component, bundle, profile, session, vault, preflight, fingerprint }`。只有全部传入的绝对期望都与解析出的工作区、Vault 和已加载模块一致时，`preflight.safeToWrite` 才为 `true`。`moduleFingerprint` 标识已加载的 filesystem 包；提供 `expectedModuleRoot` 时，`moduleWithinExpectedRoot` 证明包来源。

### Vault 工具

- `wiki_read(id, depth?)` — 返回 `{ id, frontmatter, body, links, linkedNotes, version, mtime, modifiedExternally }`。`version` 是原始笔记文本的 SHA-1，也是回传给 `baseVersion` 的值。
- `wiki_search(query, exactTitle?, maxResults?)` — 返回 `{ hits, total, truncated, fused, semantic }`；每条命中带 `id`、`title`、`score`、`backlinks`、`expired`。
- `wiki_index(under?, maxNotes?, includeTags?)` — 仅在 `advancedTools: true` 时注册。返回 `{ under, total, shown, truncated, directories, tags }`；`directories` 为 `[{ dir, count, notes }]`，`tags` 为 `[{ tag, count, notes }]`。
- `wiki_write(id, content, mode?, baseVersion?, requireExisting?)` — 返回 `{ id, mode, bytes, version }`。`mode` 为 `append` 或 `overwrite`；`requireExisting` 表示只更新、不新建。
- `wiki_history(id, limit?)` — 返回 `{ commits: [{ hash, date, message, author }] }`。
- `wiki_restore(id, hash, baseVersion)` — 返回写入后的 version；必须把当前 `version` 作为 `baseVersion`。
- `memory_forget(id, baseVersion)` — 将笔记归档到 `archive/<id>`；笔记仍可读取，默认不出现在搜索与图中。

### 图工具

- `wiki_graph(id?, depth?, maxNodes?, maxEdges?, includeKeyword?)` — 返回 `{ nodes, edges, truncated, edgesTruncated, nodesTotal, nodesReturned, edgesTotal, edgesReturned, edgesDropped, effectiveMaxNodes, effectiveMaxEdges, excludedDirs }`。显式链接没有 `type`；关键词边带 `type: 'keyword'`、`keywords` 与 `weight`。
- `wiki_graph_audit()` — 仅在 `advancedTools: true` 时注册。返回 `{ indexedNodes, checkedLinks, excludedDirsApplied, excludedNodesInIndex, excludedEdgeEndpoints, archiveNodesInIndex, archiveEdgeEndpoints, skippedEntries, scanStable, complete, archiveExcluded, snapshotId }`。
- `wiki_graph_page(kind, id?, depth?, pageSize?, includeKeyword?, cursor?)` — 仅在 `advancedTools: true` 时注册。返回 `{ kind, nodes, edges, total, offset, pageSize, nextCursor, snapshotId, excludedDirs }`。用 `nextCursor` 继续，并保持相同的 `kind`、`id`、`depth` 与 `includeKeyword`；图变化时返回 `stale graph snapshot`。

### 策展工具

- `memory_recall(query, maxResults?)` — 命中形状同 `wiki_search`；自动捕获笔记被隐藏并从 `total` 中扣除。
- `memory_capture(title, summary, details?, tags?, id?, scope?, mode?, requireExisting?, conflictPolicy?, category?, supersedes?, source_session?, commit?, verified?)` — 返回 `{ written, id, mode, conflict, version, created?, updated?, committed?, category?, superseded?, supersedeErrors? }`。`category` 把笔记落到 `<notesDir>/<category>/`；`supersedes` 在写入后归档列出的笔记。
- `memory_correct(id, baseVersion, summary, details?, tags?)` — 返回同样的写入字段，`mode: 'overwrite'`、`conflict: false`。
- `memory_compact(scope?, maxAgeDays?, keepSessions?, dryRun?)` — 返回 `{ compacted, kept, archived, archivedIds }`；`dryRun` 时另有 `wouldArchive`。

### 语义搜索

`wiki_semantic_search(query, maxResults?)` 返回命中数组。只有 vector 包配置了 endpoint 与 model 并启用时才注册。

## 配置参考

profile 的行 patch 会替换该行的整个配置对象；请重复该行仍然需要的每个键。

### Bundle patch 默认值

| 条目 | 关键默认值 |
|---|---|
| `memory-scope` | `role: 'scoped'`、`scopePrefix: 'agents'`、`sharedPrefixes: ['shared/']` |
| `memory-queue` | `crossProcessLock: true`、`laneArgument: 'id'`、`toolNames: ['wiki_write', 'wiki_restore', 'memory_forget', 'memory_compact']` |
| `memory-git` | `prefixes: ['shared/', 'agents/']`、`nestedRepo: 'init'`、`toolNames: ['wiki_write', 'wiki_restore', 'memory_forget']` |
| `tool-memory-filesystem` | `vaultRoot: '.plugins/memory'`、`extensions: ['.md']`、`maxLinkDepth: 1`、`maxSearchResults: 20`、`advancedTools: false` |
| `memory-curator` | `notesDir: 'shared/notes'`、`conflictPolicy: 'ask'`、`defaultScope: 'shared'` |
| `tool-memory-graph` | `vaultRoot: '.plugins/memory'`、`maxDepth: 1`、`maxNodes: 200`、`maxEdges: 1000`、`keywordEdges: true`、`keywordMaxDocFraction: 0.5`、`keywordEdgeTopK: 8`、`advancedTools: false` |
| `tool-memory-vector` | 禁用 |

### tool-memory-filesystem

| 配置 | 默认值 | 含义 |
|---|---|---|
| `vaultRoot` | `''` | Vault 根；空值解析为 `<session cwd>/.dsh/memory/` |
| `extensions` | `['.md']` | 视为笔记的文件 |
| `maxLinkDepth` | `1` | `wiki_read` 跟随 `[[link]]` 的最大跳数 |
| `maxSearchResults` | `20` | `wiki_search` 默认命中上限 |
| `maxIndexNotes` | `500` | `wiki_index` 默认列出上限 |
| `indexHiddenDirs` | `false` | 索引固定排除项之外的点目录 |
| `excludeDirs` | `['archive']` | 从索引与图谱排除的顶层目录 |
| `indexCacheSize` | `0` | 跨调用缓存的 Vault 搜索索引数 |
| `bundleName` | `''` | `memory_runtime_info` 报告的 Bundle 名 |
| `bundleVersion` | `''` | `memory_runtime_info` 报告的 Bundle 版本 |
| `advancedTools` | `false` | 注册 `wiki_index` 管理工具 |

### tool-memory-graph

| 配置 | 默认值 | 含义 |
|---|---|---|
| `vaultRoot` | `''` | Vault 根；与 filesystem 条目一致解析 |
| `extensions` | `['.md']` | 视为笔记的文件 |
| `maxDepth` | `1` | 子图默认深度 |
| `maxDepthLimit` | `20` | 深度硬上限 |
| `maxNodes` | `200` | 默认节点上限 |
| `maxNodesLimit` | `2000` | 节点硬上限 |
| `maxEdges` | `1000` | 默认边上限 |
| `maxEdgesLimit` | `20000` | 边硬上限 |
| `pageSizeLimit` | `250` | `wiki_graph_page` 页大小上限 |
| `pageScanNodesLimit` | `5000` | 分页节点扫描上限 |
| `pageScanEdgesLimit` | `250000` | 分页边扫描上限 |
| `indexHiddenDirs` | `false` | 索引点目录 |
| `excludeDirs` | `['archive']` | 排除的顶层目录 |
| `keywordEdges` | `true` | 是否包含派生关键词边 |
| `keywordMaxDocFraction` | `1` | 丢弃被超过该比例笔记共享的词 |
| `keywordEdgeTopK` | `0` | 每个节点的互近邻关键词边数；`0` 关闭剪枝 |
| `subgraphEdgeScope` | `'full'` | 子图关键词边取自全量列表还是 frontier |
| `advancedTools` | `false` | 注册 `wiki_graph_audit` 与 `wiki_graph_page` |

### tool-memory-vector

| 配置 | 默认值 | 含义 |
|---|---|---|
| `vaultRoot` | `''` | Vault 根 |
| `extensions` | `['.md']` | 视为笔记的文件 |
| `endpoint` | 必填 | OpenAI 兼容的 embeddings 端点 |
| `model` | 必填 | 嵌入模型名 |
| `apiKey` | `''` | 内联密钥；优先使用 `apiKeyEnv` |
| `apiKeyEnv` | `'DSH_MEMORY_EMBEDDING_API_KEY'` | 保存密钥的环境变量 |
| `requestTimeoutMs` | `30000` | 嵌入请求超时 |
| `maxResults` | `10` | 语义命中上限 |
| `maxCharsPerNote` | `8000` | 每篇笔记嵌入的字符数 |
| `batchSize` | `16` | 每次请求嵌入的笔记数 |
| `indexHiddenDirs` | `false` | 索引点目录 |
| `maxEmbeddingSpaces` | `4` | 保留的嵌入空间缓存数 |

### memory-queue

| 配置 | 默认值 | 含义 |
|---|---|---|
| `toolNames` | `['wiki_write']` | 受锁包装的工具 |
| `vaultRoot` | `''` | 存放锁目录的 Vault 根 |
| `crossProcessLock` | `false` | 启用跨进程 `mkdir` 锁 |
| `laneArgument` | `''` | 用作锁车道的参数 |
| `lockStaleMs` | `15000` | 心跳不再变化后多久进入 stale 锁回收判定 |
| `lockHeartbeatMs` | `2000` | 心跳写入间隔 |
| `lockTimeoutMs` | `30000` | 等待锁的最长时间 |
| `lockRetryMs` | `100` | 等待期间的重试间隔 |
| `reclaimForeignLocks` | `false` | 未校验 PID 时回收其他主机的 stale 锁 |

### memory-git

| 配置 | 默认值 | 含义 |
|---|---|---|
| `toolNames` | `['wiki_write']` | 成功后触发提交的工具 |
| `idArgument` | `'id'` | 携带笔记 id 的参数 |
| `vaultRoot` | `''` | Git 工作树 |
| `prefixes` | `['shared/', 'agents/']` | 会被提交的 id 前缀 |
| `nestedRepo` | `'init'` | `init`、`inherit` 或 `own` |
| `autoInit` | `true` | 缺失时创建 Vault 本地仓库 |
| `authorName` | `'dsh-memory-git'` | 命令级提交作者名 |
| `authorEmail` | `'dsh-memory-git@localhost'` | 命令级提交作者邮箱 |
| `commitPrefix` | `'wiki_write'` | 提交主题前缀；换行会被折叠 |
| `indexLockRetries` | `30` | `index.lock` 重试次数 |
| `indexLockRetryMs` | `100` | `index.lock` 重试间隔 |

### memory-scope

| 配置 | 默认值 | 含义 |
|---|---|---|
| `acceptanceMode` | `'off'` | `off`、`read-only` 或 `bounded-write` |
| `acceptanceCwd` | `''` | 受限写入要求的工作区 |
| `acceptanceWritePrefixes` | `[]` | 受限写入允许的 id 前缀 |
| `toolNames` | `['wiki_write']` | 其 id 参数会被改写的工具 |
| `idArgument` | `'id'` | 携带笔记 id 的参数 |
| `scopePrefix` | `'agents'` | 命名空间根 |
| `sharedPrefixes` | `['shared/']` | 直接透传的 id 前缀 |
| `role` | `'scoped'` | `scoped` 或 `curator` |
| `agentKey` | `''` | 稳定命名空间键；空值使用会话 id |

### memory-curator

| 配置 | 默认值 | 含义 |
|---|---|---|
| `conflictPolicy` | `'ask'` | 标题冲突时的 `ask` 或 `skip` |
| `defaultScope` | `'shared'` | `shared` 或 `private` |
| `notesDir` | `'shared/notes'` | 共享策展目录 |
| `categories` | `{}` | 分类到选择标签列表的路由 |
| `autoCaptureCompact.enabled` | `false` | 启用自动捕获压缩 pass |
| `autoCaptureCompact.keepSessions` | `0` | 启用压缩时保留的会话数 |

### memory-anchor

| 配置 | 默认值 | 含义 |
|---|---|---|
| `contextName` | `'memory-anchor:discipline'` | 系统提示词小节名 |
| `order` | `135` | 小节顺序 |
| `recallReminder` | `true` | 渲染召回提示行 |
| `captureReminder` | `true` | 渲染捕获提示行 |
| `recallText` | 内置 | 覆盖召回提示行 |
| `captureText` | 内置 | 覆盖捕获提示行 |
| `vaultHint` | `true` | 存在记忆工具时渲染 Vault 句子 |
| `autoCapture` | `true` | 追加逐回合摘要 |
| `captureNotePrefix` | `'shared/notes/auto-capture/'` | 捕获笔记前缀 |
| `excerptChars` | `200` | 每条消息摘录上限 |

### todo-anchor

| 配置 | 默认值 | 含义 |
|---|---|---|
| `toolName` | `'todo_write'` | 被观察的清单工具 |
| `todosArgument` | `'todos'` | 携带清单的参数 |
| `contextName` | `'todo-anchor:list'` | 系统提示词小节名 |
| `order` | `130` | 小节顺序 |
| `reminder` | `true` | 渲染提示 |
| `maxItems` | `50` | 每次提示渲染的条目上限 |

### memory-mcp

| 参数 | 默认值 | 含义 |
|---|---|---|
| `--vault` | `<cwd>/.plugins/memory/` | 通过 stdio 提供的 Vault 根；未传该参数时 `DSH_MEMORY_VAULT` 覆盖默认值 |
| `--max-link-depth` | `1` | 读取时跟随的链接深度 |
| `--notes-dir` | `shared/notes` | MCP `memory_capture` 的共享区 |

## 环境变量

| 变量 | 使用方 | 含义 |
|---|---|---|
| `DSH_MEMORY_CONFLICT_POLICY` | `memory-curator` | `ask` 或 `skip`；为 headless 运行放宽默认值，且永远不会把已配置的 `skip` 收紧 |
| `DSH_MEMORY_EMBEDDING_API_KEY` | `tool-memory-vector` | embeddings 端点的 Bearer 令牌 |
| `DSH_MEMORY_VAULT` | filesystem、graph、vector、queue、git、MCP | 覆盖默认 Vault 位置；显式的非默认 `vaultRoot` 仍优先 |
| `DSH_MEMORY_TIMEZONE` | memory-time 消费者 | 生成时间戳的 IANA 时区，默认 Asia/Shanghai |
| `DSH_HOME`、`DSH_PROFILE`、`DSH_PROFILE_DIR`、`DSH_SESSION_ID` | Harness | `memory_runtime_info` 报告的运行态事实 |

## 状态字段

| 字段 | 工具 | 含义 |
|---|---|---|
| `version` | `wiki_read`、`wiki_write`、`memory_correct`、`memory_capture` | 笔记文本的 SHA-1；作为 `baseVersion` 回传 |
| `committed` | 挂载 `memory-git` 的写入工具 | 仅当 git 命令完成时为 `true`；`false` 或缺失表示文件已存在但提交未完成 |
| `conflict` | `memory_capture` | 标题冲突需要策略裁决 |
| `truncated` | `wiki_search`、`wiki_index`、`wiki_graph_page` | 结果上限截断了返回列表 |
| `edgesTruncated` | `wiki_graph` | 边上限截断了返回的边 |
| `superseded` | `memory_capture` | 合并步骤归档的笔记 |
| `forgotten` | `memory_forget` | 归档移动成功 |

## 关联

- [usage.md](usage.zh.md) — 安装、配置示例与工作流
- [governance.md](governance.zh.md) — 生命周期与保留策略
- [architecture.md](architecture.zh.md) — 分层与写协调
- [compatibility.md](compatibility.zh.md) — 已验证的 Harness 与 Cordis 版本
