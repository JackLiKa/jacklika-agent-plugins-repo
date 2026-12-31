# Reference

Complete tool and configuration reference for the `@jacklika` memory suite. Package READMEs explain behavior and edge cases; this page is the index that answers "which tool, which option, which default".

## Tool catalog

| Tool | Package | Writes | Purpose |
|---|---|---|---|
| `memory_runtime_info` | `tool-memory-filesystem` | no | Runtime identity, resolved Vault, write preflight |
| `wiki_read` | `tool-memory-filesystem` | no | Read one note, follow `[[links]]` |
| `wiki_search` | `tool-memory-filesystem` | no | Lexical search; optionally fused with semantic results |
| `wiki_index` | `tool-memory-filesystem` | no | Notes grouped by directory and frontmatter tag |
| `wiki_write` | `tool-memory-filesystem` | yes | Create, append, or overwrite a note |
| `wiki_history` | `tool-memory-filesystem` | no | Git history of one note |
| `wiki_restore` | `tool-memory-filesystem` | yes | Roll a note forward to an earlier commit |
| `wiki_graph` | `tool-memory-graph` | no | Link and keyword graph, whole Vault or subgraph |
| `wiki_graph_audit` | `tool-memory-graph` | no | Archive/exclusion isolation audit |
| `wiki_graph_page` | `tool-memory-graph` | no | Snapshot-validated node/edge pagination |
| `wiki_semantic_search` | `tool-memory-vector` | no | Embedding search (vector package disabled by default) |
| `memory_recall` | `memory-curator` | no | Recall prior notes; hides auto-capture noise |
| `memory_capture` | `memory-curator` | yes | Capture a conclusion, with conflict detection |
| `memory_correct` | `memory-curator` | yes | Replace one note under its current version |
| `memory_forget` | `tool-memory-filesystem` | yes | Archive one note under `archive/` |
| `memory_compact` | `memory-curator` | yes | Archive old captures or stale unlinked notes |

`wiki_index`, `wiki_graph_audit`, and `wiki_graph_page` are management tools: they register only with `advancedTools: true` on `tool-memory-filesystem` or `tool-memory-graph`. The default Bundle keeps their packages and capability available without adding their schemas to the model request.

## Tool contracts

### Runtime identity

`memory_runtime_info(expectedCwd?, expectedVaultRoot?, expectedModuleRoot?, expectedProfile?)` returns `{ schemaVersion, component, bundle, profile, session, vault, preflight, fingerprint }`. `preflight.safeToWrite` is `true` only when every supplied absolute expectation matches the resolved workspace, Vault, and loaded module. `moduleFingerprint` identifies the loaded filesystem package; `moduleWithinExpectedRoot` proves package provenance when `expectedModuleRoot` is supplied.

### Vault tools

- `wiki_read(id, depth?)` — returns `{ id, frontmatter, body, links, linkedNotes, version, mtime, modifiedExternally }`. `version` is the SHA-1 of the raw note text and is the value to pass back as `baseVersion`.
- `wiki_search(query, exactTitle?, maxResults?)` — returns `{ hits, total, truncated, fused, semantic }`; each hit carries `id`, `title`, `score`, `backlinks`, `expired`.
- `wiki_index(under?, maxNotes?, includeTags?)` — available only with `advancedTools: true`. Returns `{ under, total, shown, truncated, directories, tags }`; `directories` is `[{ dir, count, notes }]`, `tags` is `[{ tag, count, notes }]`.
- `wiki_write(id, content, mode?, baseVersion?, requireExisting?)` — returns `{ id, mode, bytes, version }`. `mode` is `append` or `overwrite`; `requireExisting` makes the write update-only.
- `wiki_history(id, limit?)` — returns `{ commits: [{ hash, date, message, author }] }`.
- `wiki_restore(id, hash, baseVersion)` — returns the written version; requires the current `version` as `baseVersion`.
- `memory_forget(id, baseVersion)` — archives one note under `archive/<id>`; the note stays readable and is excluded from search/graph by default.

### Graph tools

- `wiki_graph(id?, depth?, maxNodes?, maxEdges?, includeKeyword?)` — returns `{ nodes, edges, truncated, edgesTruncated, nodesTotal, nodesReturned, edgesTotal, edgesReturned, edgesDropped, effectiveMaxNodes, effectiveMaxEdges, excludedDirs }`. Explicit links have no `type`; keyword edges carry `type: 'keyword'`, `keywords`, and `weight`.
- `wiki_graph_audit()` — available only with `advancedTools: true`. Returns `{ indexedNodes, checkedLinks, excludedDirsApplied, excludedNodesInIndex, excludedEdgeEndpoints, archiveNodesInIndex, archiveEdgeEndpoints, skippedEntries, scanStable, complete, archiveExcluded, snapshotId }`.
- `wiki_graph_page(kind, id?, depth?, pageSize?, includeKeyword?, cursor?)` — available only with `advancedTools: true`. Returns `{ kind, nodes, edges, total, offset, pageSize, nextCursor, snapshotId, excludedDirs }`. Continue with `nextCursor` and the same `kind`, `id`, `depth`, and `includeKeyword`; a changed graph returns `stale graph snapshot`.

### Curation tools

- `memory_recall(query, maxResults?)` — same hit shape as `wiki_search`; auto-capture notes are hidden and subtracted from `total`.
- `memory_capture(title, summary, details?, tags?, id?, scope?, mode?, requireExisting?, conflictPolicy?, category?, supersedes?, source_session?, commit?, verified?)` — returns `{ written, id, mode, conflict, version, created?, updated?, committed?, category?, superseded?, supersedeErrors? }`. `category` files the note under `<notesDir>/<category>/`; `supersedes` archives the listed notes after the write.
- `memory_correct(id, baseVersion, summary, details?, tags?)` — returns the same write fields with `mode: 'overwrite'` and `conflict: false`.
- `memory_compact(scope?, maxAgeDays?, keepSessions?, dryRun?)` — returns `{ compacted, kept, archived, archivedIds }`; with `dryRun`, also `wouldArchive`.

### Semantic search

`wiki_semantic_search(query, maxResults?)` returns a hit array. It is registered only when the vector package is enabled with an endpoint and model.

## Configuration reference

A profile row patch replaces the entire config object for that row; repeat every key the row still needs.

### Bundle patch defaults

| Row | Key defaults |
|---|---|
| `memory-scope` | `role: 'scoped'`, `scopePrefix: 'agents'`, `sharedPrefixes: ['shared/']` |
| `memory-queue` | `crossProcessLock: true`, `laneArgument: 'id'`, `toolNames: ['wiki_write', 'wiki_restore', 'memory_forget', 'memory_compact']` |
| `memory-git` | `prefixes: ['shared/', 'agents/']`, `nestedRepo: 'init'`, `toolNames: ['wiki_write', 'wiki_restore', 'memory_forget']` |
| `tool-memory-filesystem` | `vaultRoot: '.plugins/memory'`, `extensions: ['.md']`, `maxLinkDepth: 1`, `maxSearchResults: 20`, `advancedTools: false` |
| `memory-curator` | `notesDir: 'shared/notes'`, `conflictPolicy: 'ask'`, `defaultScope: 'shared'` |
| `tool-memory-graph` | `vaultRoot: '.plugins/memory'`, `maxDepth: 1`, `maxNodes: 200`, `maxEdges: 1000`, `keywordEdges: true`, `keywordMaxDocFraction: 0.5`, `keywordEdgeTopK: 8`, `advancedTools: false` |
| `tool-memory-vector` | disabled |

### tool-memory-filesystem

| Key | Default | Meaning |
|---|---|---|
| `vaultRoot` | `''` | Vault root; empty resolves `<session cwd>/.dsh/memory/` |
| `extensions` | `['.md']` | Files treated as notes |
| `maxLinkDepth` | `1` | Maximum `[[link]]` hops for `wiki_read` |
| `maxSearchResults` | `20` | Default `wiki_search` hit cap |
| `maxIndexNotes` | `500` | Default `wiki_index` listing cap |
| `indexHiddenDirs` | `false` | Index dot-directories other than the fixed exclusions |
| `excludeDirs` | `['archive']` | Top-level directories excluded from index and graph |
| `indexCacheSize` | `0` | Number of Vault search indexes cached between calls |
| `bundleName` | `''` | Bundle name reported by `memory_runtime_info` |
| `bundleVersion` | `''` | Bundle version reported by `memory_runtime_info` |
| `advancedTools` | `false` | Register the `wiki_index` management tool |

### tool-memory-graph

| Key | Default | Meaning |
|---|---|---|
| `vaultRoot` | `''` | Vault root; resolve it like the filesystem row |
| `extensions` | `['.md']` | Files treated as notes |
| `maxDepth` | `1` | Default subgraph depth |
| `maxDepthLimit` | `20` | Hard depth clamp |
| `maxNodes` | `200` | Default node cap |
| `maxNodesLimit` | `2000` | Hard node clamp |
| `maxEdges` | `1000` | Default edge cap |
| `maxEdgesLimit` | `20000` | Hard edge clamp |
| `pageSizeLimit` | `250` | Page size clamp for `wiki_graph_page` |
| `pageScanNodesLimit` | `5000` | Node scan limit for paging |
| `pageScanEdgesLimit` | `250000` | Edge scan limit for paging |
| `indexHiddenDirs` | `false` | Index dot-directories |
| `excludeDirs` | `['archive']` | Excluded top-level directories |
| `keywordEdges` | `true` | Include derived keyword edges |
| `keywordMaxDocFraction` | `1` | Drop terms shared by more than this fraction of notes |
| `keywordEdgeTopK` | `0` | Mutual top-K keyword edges per note; `0` disables pruning |
| `subgraphEdgeScope` | `'full'` | Subgraph keyword edges from the full list or the frontier |
| `advancedTools` | `false` | Register `wiki_graph_audit` and `wiki_graph_page` |

### tool-memory-vector

| Key | Default | Meaning |
|---|---|---|
| `vaultRoot` | `''` | Vault root |
| `extensions` | `['.md']` | Files treated as notes |
| `endpoint` | required | OpenAI-compatible embeddings endpoint |
| `model` | required | Embedding model name |
| `apiKey` | `''` | Inline key; prefer `apiKeyEnv` |
| `apiKeyEnv` | `'DSH_MEMORY_EMBEDDING_API_KEY'` | Environment variable holding the key |
| `requestTimeoutMs` | `30000` | Embedding request timeout |
| `maxResults` | `10` | Maximum semantic hits |
| `maxCharsPerNote` | `8000` | Characters embedded per note |
| `batchSize` | `16` | Notes embedded per request |
| `indexHiddenDirs` | `false` | Index dot-directories |
| `maxEmbeddingSpaces` | `4` | Cached embedding spaces retained |

### memory-queue

| Key | Default | Meaning |
|---|---|---|
| `toolNames` | `['wiki_write']` | Tools wrapped by the lock |
| `vaultRoot` | `''` | Vault root hosting the lock directory |
| `crossProcessLock` | `false` | Enable the cross-process `mkdir` lock |
| `laneArgument` | `''` | Argument used as the lock lane |
| `lockStaleMs` | `15000` | Age after which an unchanged lock becomes eligible for stale-lock reclaim |
| `lockHeartbeatMs` | `2000` | Heartbeat write interval |
| `lockTimeoutMs` | `30000` | Maximum wait for the lock |
| `lockRetryMs` | `100` | Retry interval while waiting |
| `reclaimForeignLocks` | `false` | Reclaim stale locks owned by another host without PID verification |

### memory-git

| Key | Default | Meaning |
|---|---|---|
| `toolNames` | `['wiki_write']` | Tools whose success triggers a commit |
| `idArgument` | `'id'` | Argument carrying the note id |
| `vaultRoot` | `''` | Git working tree |
| `prefixes` | `['shared/', 'agents/']` | Id prefixes that are committed |
| `nestedRepo` | `'init'` | `init`, `inherit`, or `own` |
| `autoInit` | `true` | Create a Vault-local repository when missing |
| `authorName` | `'dsh-memory-git'` | Command-local commit author name |
| `authorEmail` | `'dsh-memory-git@localhost'` | Command-local commit author email |
| `commitPrefix` | `'wiki_write'` | Commit subject prefix; line breaks are folded |
| `indexLockRetries` | `30` | `index.lock` retry attempts |
| `indexLockRetryMs` | `100` | `index.lock` retry interval |

### memory-scope

| Key | Default | Meaning |
|---|---|---|
| `acceptanceMode` | `'off'` | `off`, `read-only`, or `bounded-write` |
| `acceptanceCwd` | `''` | Required workspace for bounded writes |
| `acceptanceWritePrefixes` | `[]` | Allowed id prefixes for bounded writes |
| `toolNames` | `['wiki_write']` | Tools whose id argument is namespaced |
| `idArgument` | `'id'` | Argument carrying the note id |
| `scopePrefix` | `'agents'` | Namespace root |
| `sharedPrefixes` | `['shared/']` | Id prefixes that pass through |
| `role` | `'scoped'` | `scoped` or `curator` |
| `agentKey` | `''` | Stable namespace key; empty uses the session id |

### memory-curator

| Key | Default | Meaning |
|---|---|---|
| `conflictPolicy` | `'ask'` | `ask` or `skip` on a title conflict |
| `defaultScope` | `'shared'` | `shared` or `private` |
| `notesDir` | `'shared/notes'` | Shared curated directory |
| `categories` | `{}` | Category to selector-tag list routing |
| `autoCaptureCompact.enabled` | `false` | Enable the auto-capture compaction pass |
| `autoCaptureCompact.keepSessions` | `0` | Sessions kept when compaction is enabled |

### memory-anchor

| Key | Default | Meaning |
|---|---|---|
| `contextName` | `'memory-anchor:discipline'` | System-prompt section name |
| `order` | `135` | Section order |
| `recallReminder` | `true` | Render the recall line |
| `captureReminder` | `true` | Render the capture line |
| `recallText` | built-in | Override the recall line |
| `captureText` | built-in | Override the capture line |
| `vaultHint` | `true` | Render the Vault sentence when memory tools are present |
| `autoCapture` | `true` | Append per-turn summaries |
| `captureNotePrefix` | `'shared/notes/auto-capture/'` | Capture note prefix |
| `excerptChars` | `200` | Per-message excerpt cap |

### todo-anchor

| Key | Default | Meaning |
|---|---|---|
| `toolName` | `'todo_write'` | Tool observed for the list |
| `todosArgument` | `'todos'` | Argument carrying the list |
| `contextName` | `'todo-anchor:list'` | System-prompt section name |
| `order` | `130` | Section order |
| `reminder` | `true` | Render the reminder |
| `maxItems` | `50` | Items rendered per prompt |

### memory-mcp

| Flag | Default | Meaning |
|---|---|---|
| `--vault` | `<cwd>/.plugins/memory/` | Vault root served over stdio; `DSH_MEMORY_VAULT` overrides the default when the flag is absent |
| `--max-link-depth` | `1` | Link depth followed by reads |
| `--notes-dir` | `shared/notes` | Shared zone for MCP `memory_capture` |

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `DSH_MEMORY_CONFLICT_POLICY` | `memory-curator` | `ask` or `skip`; relaxes the default for headless runs and can never tighten a configured `skip` |
| `DSH_MEMORY_EMBEDDING_API_KEY` | `tool-memory-vector` | Bearer token for the embeddings endpoint |
| `DSH_MEMORY_VAULT` | filesystem, graph, vector, queue, git, MCP | Overrides the default Vault location; an explicit non-default `vaultRoot` still wins |
| `DSH_MEMORY_TIMEZONE` | memory-time consumers | IANA zone for generated timestamps; defaults to Asia/Shanghai |
| `DSH_HOME`, `DSH_PROFILE`, `DSH_PROFILE_DIR`, `DSH_SESSION_ID` | Harness | Runtime facts reported by `memory_runtime_info` |

## Status fields

| Field | Tools | Meaning |
|---|---|---|
| `version` | `wiki_read`, `wiki_write`, `memory_correct`, `memory_capture` | SHA-1 of the note text; pass back as `baseVersion` |
| `committed` | write tools with `memory-git` | `true` only when the git command completed; a `false` or missing value means the file exists but the commit did not |
| `conflict` | `memory_capture` | A title conflict required a policy decision |
| `truncated` | `wiki_search`, `wiki_index`, `wiki_graph_page` | A result cap cut the returned list |
| `edgesTruncated` | `wiki_graph` | The edge cap cut the returned edges |
| `superseded` | `memory_capture` | Notes archived by the consolidation step |
| `forgotten` | `memory_forget` | The archive move succeeded |

## Related

- [usage.md](usage.md) — installation, configuration examples, workflow
- [governance.md](governance.md) — lifecycle and retention policy
- [architecture.md](architecture.md) — layers and write coordination
- [compatibility.md](compatibility.md) — verified Harness and Cordis versions
