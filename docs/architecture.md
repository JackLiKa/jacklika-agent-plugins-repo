# Architecture

The memory suite is a layered design: every layer solves a different failure mode, and all layers converge on one local Markdown vault.

```
Skill          skills/memory-vault          — teaches the model how/when to use memory
  ↓
Tool calling   @jacklika/dsh-tool-memory-*  — native dsh tools
               @jacklika/dsh-memory-*       — write coordination (scope/queue/git)
  ↓
MCP            @jacklika/dsh-memory-mcp     — stdio server for non-dsh clients
  ↓
Vault          <workspace>/.plugins/memory/     — Obsidian-compatible Markdown notes
```

## Capability layers

The Bundle converges on one default path while keeping every capability available:

| Layer | Default Bundle | Explicit opt-in |
|---|---|---|
| Core read/write | filesystem, curator, queue, git, scope | configured by the Bundle patch |
| Graph | `wiki_graph` with sparse keyword-edge defaults | `wiki_graph_audit` and `wiki_graph_page` via `advancedTools` |
| Management tool group | off | `wiki_index` via `advancedTools` on the filesystem row |
| Retrieval enhancement | vector package installed but disabled | embeddings endpoint configuration |
| External protocol | off | `memory-mcp` package |
| Session capture | off | `memory-anchor` package |
| Provider adapters | off | `devin-bridge` and `llm-qoder` packages |

`advancedTools` is a per-package switch rather than a deletion: enabling it restores the management tools without changing the core tool schemas.

`pnpm bench:tools` measures the serialized model-facing schemas by booting the shipped Bundle. The 2026-12-31 baseline is 12 default tools / 15,165 bytes and 15 advanced tools / 18,111 bytes. These numbers measure schema surface; selecting the right tool also depends on the provider and its tool-choice behavior, which needs a provider-specific model run.

## The vault

- Default location: `<session cwd>/.plugins/memory/` — per-workspace, lives next to the code.
- Notes are plain Markdown with optional `---` YAML frontmatter and `[[wiki links]]`.
- `agents/<key>/` holds per-agent namespaces (writes are rewritten there by `memory-scope`); `shared/` is the curated public zone.
- The Bundle default is `<session cwd>/.plugins/memory/`; `DSH_MEMORY_VAULT` overrides it for every memory row at once for shared or cross-project Vaults. Explicit non-default `vaultRoot` values still win.
- Curator `categories` route shared captures into `shared/notes/<category>/` by tag; the advanced `wiki_index` tool reports the resulting directory and tag grouping without writing anything.

All human-facing timestamps stored in the vault use one explicit local offset, defaulting to **Asia/Shanghai (`+08:00`)**. Set `DSH_MEMORY_TIMEZONE` to another IANA zone when the deployment needs a different local clock. The single configured zone keeps note `created` frontmatter, append headings, MCP output, and audit entries consistent.

## Runtime identity and acceptance boundary

`memory_runtime_info` is the write gate for acceptance fixtures. It binds evidence from the actually loaded filesystem package to the calling session cwd and the vault root resolved for that call. The shipped Bundle also supplies its name and version through the plugin configuration. Callers provide absolute `expectedCwd` and `expectedVaultRoot`; formal deployment acceptance additionally supplies the installed package directory as `expectedModuleRoot`. The module must remain inside that root after both lexical and realpath containment checks. `preflight.safeToWrite` is true only when all supplied authoritative expectations match. The returned fingerprint covers the runtime identity, profile hint, workspace, and vault state, so reports can identify which instance they tested.

This attestation is deliberately layered rather than a universal deployment PASS. The profile name is a non-authoritative environment hint and can be unavailable. An unavailable expected hint is reported in `warnings`; an available contradictory hint is a mismatch. Package publication, lockfile/frozen-install policy, host-process provenance, runtime behavior, and data-safety checks remain separate gates. A functional acceptance report must retain those statuses independently instead of inferring one from another.

## Graph observability and archives

`wiki_graph` removes `excludeDirs` (default `['archive']`) **before** constructing nodes, resolving `[[link]]` targets, or deriving keyword edges. A link to an archived-only target remains unresolved; it is not redirected to `archive/`. Direct `wiki_read` still works for an archived id, while centering `wiki_graph` on an existing excluded note returns a distinct exclusion error. The result's `excludedDirs` reports the configured policy, not the number of notes excluded.

`wiki_graph` reports `nodesTotal`/`nodesReturned` and `edgesTotal`/`edgesReturned`/`edgesDropped`, plus the existing `truncated`/`edgesTruncated`. `edgesTotal` counts edges **among the returned nodes** before the edge cap; edges involving nodes lost to the node cap are not counted. Only `truncated:false` **and** `edgesTruncated:false` prove the returned graph is exhaustive. Per-call `maxNodes`/`maxEdges` overrides can raise the default budgets for an audit, but are clamped to configured `maxNodesLimit`/`maxEdgesLimit`; `effectiveMaxNodes`/`effectiveMaxEdges` disclose the applied caps. Raise budgets carefully to avoid oversized tool responses.

For vault-wide archive isolation, enable `advancedTools` and use `wiki_graph_audit()`: it checks the index and edge endpoints before output capping and returns `archiveExcluded` with `complete`, `scanStable`, `skippedEntries`, and a content fingerprint. A false `complete` is not evidence of isolation. To consume the actual complete node/edge lists without expanding one model response, use `wiki_graph_page(kind:'nodes'|'edges', pageSize, cursor?)`. Pages are ordered deterministically and bounded per response; each rebuilds and rechecks the vault, rejecting a stale fingerprint instead of silently mixing revisions. This is optimistic consistency, not an atomic snapshot against external writers; very large scans can exceed server-work limits.

## Write-coordination chain (tool-calling path)

```
wiki_write("notes/x.md")
  → memory-scope   rewrites id to agents/<key>/notes/x.md (structural conflict prevention;
                   shared/ passes through, role: curator bypasses)
  → memory-queue   FIFO lane + optional cross-process mkdir lock with heartbeat liveness
  → memory-git     commits the note into the vault's own git repo (prefixes: ['shared/', 'agents/'])
  → wiki_write     baseVersion optimistic check + atomic temp-file rename
```

Each layer is a separate opt-in `tools/execute` waterfall decorator; `wiki_write` itself is never modified. Mount order is load order.

## MCP path

`dsh-memory-mcp` is a standalone Node stdio server implementing the shared core tools (with a simplified AND search) plus `memory_capture`, `memory_correct`, `memory_forget`, and `note:///` resources. One server process serializes its own writes — the single-writer deployment. Caveats (documented in [security.md](security.md)):

- Serialization is per server process; independent MCP processes and direct filesystem writers are not covered — `baseVersion` and atomic rename remain the safety net.
- MCP-origin writes do not produce git commits; `memory-git` runs on the dsh tool-calling path only.

