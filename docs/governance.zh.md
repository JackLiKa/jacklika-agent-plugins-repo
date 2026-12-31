# 记忆治理

面向长期使用 Vault 的标准生命周期：哪些是临时证据、哪些是策展知识，笔记如何晋升、合并、退役，以及每一步由哪个工具强制执行。Vault 是持久记录，本文是这些工具所假设的策略。

## 为什么需要

没有策略的 Vault 会同时向三个方向膨胀：逐回合捕获无限累积、同一结论换个标题再写一遍、派生关键词边多过真实链接，直到图谱查询不再携带信号。本套件已经提供了阻止这三类退化的机制；本文说明它们应当如何组合使用。

## 两个层级

| 层级 | 位置 | 写入方 | 读取方 | 保留策略 |
|---|---|---|---|---|
| 工作记忆 | `shared/notes/auto-capture/<session>.md` | `memory-anchor` 每回合后 | 直接 `wiki_read` / 会话回放 | 仅最近 N 个会话 |
| 策展记忆 | `shared/notes/<category>/<slug>.md` | `memory_capture`、`memory_correct` | `memory_recall`、`wiki_search`、`wiki_index`、`wiki_graph` | 直到被替代或退役 |
| 私有记忆 | `agents/<key>/` | 带 `scope: private` 的 `memory_capture` | 所属 agent 命名空间 | 遵循同一规则 |
| 退役记忆 | `archive/<original id>` | `memory_forget`、`memory_compact` | 仅直接 `wiki_read` | 保留在 Vault 的 git 历史中 |

工作记忆是证据，不是知识。其他会话需要依赖的内容，必须通过一次显式 `memory_capture` 晋升为策展记忆；召回会隐藏工作记忆，记账永远不会挤掉结论。

## 生命周期

1. **临时** — 回合结束，`memory-anchor` 向该会话的自动捕获笔记追加一节。不做分类，不建类目。
2. **晋升** — 在有意义的任务结束时，`memory_capture` 写入稳定结论，带 `title`、`tags` 与 `category`。id 由标题推导，因此相同标题会更新同一篇笔记。
3. **修订** — 结论变化时，`memory_correct` 按当前 `baseVersion` 替换正文；带 `requireExisting: true` 的 `memory_capture` 是同一操作，但不需要先读。绝不要为变化后的结论再新增一篇笔记。
4. **合并** — 多篇笔记描述同一主题时，写一篇规范笔记并传 `supersedes: [旧 id]`。新笔记提交后，被列出的旧笔记会被归档，并在 frontmatter 中记录这些 id。
5. **退役** — 不再成立且没有替代的笔记用 `memory_forget` 归档；无人引用且过期的笔记由 `memory_compact` 的 `scope: "stale"` 归档。

## 写入规则

- 先搜后写：先 `memory_recall`；若已有笔记覆盖该主题，修订它，而不是新增同辈笔记。
- 一篇笔记一个结论。长报告属于代码仓库，不属于 Vault；Vault 只保留决策和一个指针。
- 用 `category` 给稳定归宿；调用方没有显式分类时，让 `categories` 按标签路由。
- 归档而不删除。`archive/` 不参与搜索与图谱结果，但仍可读取且已提交。
- 用显式 `[[链接]]` 而非共享词汇导航；关键词边是发现辅助，不是结构。

## 保留策略

| 内容 | 规则 | 执行方 |
|---|---|---|
| 工作记忆 | 只保留最近 10 个会话，其余归档 | `autoCaptureCompact.keepSessions` + `memory_compact` |
| 策展记忆 | 保留到被替代、被修订或被退役 | `memory_correct`、`supersedes`、`memory_forget` |
| 过期无入链笔记 | 90 天无入链后归档 | `memory_compact` 的 `scope: "stale"` |
| 退役笔记 | 保留在 `archive/` 与 git 中，绝不删除 | `memory_forget` |

## 维护节奏

| 时机 | 动作 |
|---|---|
| 每个任务 | 先 `memory_recall`，结束时做一次 `memory_capture`/`memory_correct` |
| 每月 | 用 `dryRun: true` 预览 `memory_compact`，再执行真实归档；检查 `wiki_index` 的类目与标签 |
| 每月 | 用 `includeKeyword: false` 检查 `wiki_graph` 的链接结构，只在发现时开启关键词边 |
| 每季 | 复核 `categories` 映射，退役已不再成立的决策笔记 |

`wiki_index` 是管理工具；每月检查时需在 filesystem 行设置 `advancedTools: true`。Bundle 默认已带上下面这份关键词图稀疏配置；profile 示例只是把它们显式写出。

## 配置

```yaml
- id: memory-curator
  config:
    conflictPolicy: ask
    categories:
      acceptance: [acceptance, rc31, rc42]
      audit: [audit, security]
      design: [design]
      release: [release, npm]
    autoCaptureCompact:
      enabled: true
      keepSessions: 10
- id: tool-memory-graph
  config:
    keywordEdges: true
    keywordMaxDocFraction: 0.5
    keywordEdgeTopK: 8
```

`memory_compact` 归档工作记忆与过期无入链笔记。过期清理只读取显式链接，因此从不依赖派生关键词图的规模。

## 健康指标

| 指标 | 健康信号 | 偏移时的动作 |
|---|---|---|
| `wiki_index` 总数 | 随决策增长，而非随会话增长 | 归档工作记忆、合并重复 |
| 工作记忆与策展记忆之比 | 明显低于一半 | 降低 `keepSessions`，检查捕获纪律 |
| 关闭关键词边后的图边数 | 数十到低数百 | 拆分分类或退役死笔记 |
| 开启关键词边后的图边数 | 比链接边高一个数量级属正常 | 提高 `keywordMaxDocFraction`，降低 `keywordEdgeTopK` |
| 同类目下的重复标题 | 不存在 | 用 `supersedes` 合并 |

## 本策略针对的失效模式

- 每个会话一篇逐回合笔记且没有上限：由 `keepSessions` 与归档 pass 限制。
- 每次修订新增一篇笔记：由 `memory_correct` 与 `supersedes` 取代。
- 词汇主导的图：关键词边可按调用关闭、按配置过滤，并在维护 pass 中排除。
- 维护 pass 因为自己的输入而失败：过期清理只请求链接边，因此稠密关键词图不会把嵌套结果推过工具结果上限。
