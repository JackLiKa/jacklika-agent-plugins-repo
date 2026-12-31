---
description: "The dsh memory bundle: an Obsidian-compatible Markdown vault with per-agent write namespaces, serialized writes, and git history layered over dsh-base."
kind: "package-bundle"
---

# @jacklika/dsh-memory

English | [中文](README.zh.md)

## Summary

`dsh-memory` is the external Profile Bundle that mounts the complete memory chain — an Obsidian-compatible Markdown vault plus its write coordination — after `dsh-base`. Install this one package into a custom Profile; its runtime dependencies bring every member plugin.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Install the Bundle through the Harness Plugin Manager; the Profile may already exist or be created by the command:

```sh
dsh plugin --profile memory add @jacklika/dsh-memory@0.1.7-rc.44
```

Keep the Bundle after `dsh-base` and include an application layer such as `dsh-headless` or `dsh-web-app`. Semantic search stays disabled until the profile patch supplies an embeddings endpoint:

```yaml
- id: tool-memory-vector
  disabled: false
  config:
    endpoint: http://localhost:11434/v1/embeddings
    model: nomic-embed-text
```

The Bundle patch sets the vault to `<session cwd>/.plugins/memory/`; override `vaultRoot` on `tool-memory-filesystem`, `memory-queue`, `memory-git`, and `tool-memory-graph` from the profile patch if you prefer a different location. `DSH_MEMORY_VAULT` overrides this default for every memory row at once, which is the simplest cross-project or shared-vault deployment. `DSH_MEMORY_TIMEZONE` sets the IANA zone for generated timestamps; the default is Asia/Shanghai.

<a id="understand-the-implementation"></a>
## Understand the implementation

The bundle's substance is `cordis.patch.yml`, declared by the `dsh.bundle.patch` manifest field. Its insert list mounts the write ladder in waterfall order:

1. `memory-scope` rewrites private `wiki_write` ids into `agents/<agent key>/` namespaces so agents cannot collide by construction; `shared/` prefixes pass through.
2. `memory-queue` serializes surviving same-lane writes with an `mkdir` lock and heartbeat-counter liveness, so separate processes cannot interleave.
3. `memory-git` commits `shared/` and `agents/` writes, restores, and archive moves inside the lock; `nestedRepo: 'init'` keeps vault history in the vault's own `.git`, never the enclosing project repo.
4. `tool-memory-filesystem` owns the vault: the read-only `memory_runtime_info` identity/write preflight, `wiki_read`, `wiki_search`, `wiki_write`, atomic publication, optional `baseVersion` conflict detection, `wiki_history`, `wiki_restore`, and `memory_forget`. The management index `wiki_index` is registered only with `advancedTools: true`.
5. `tool-memory-graph` adds `wiki_graph` queries. `wiki_graph_audit` and snapshot-validated `wiki_graph_page` are management tools behind `advancedTools: true`. The Bundle keeps keyword edges available but ships sparse defaults (`keywordMaxDocFraction: 0.5`, `keywordEdgeTopK: 8`); per-call `includeKeyword` still controls traversal.
6. `memory-curator` registers `memory_recall`, `memory_capture`, `memory_correct`, and `memory_compact`; auto-capture notes are hidden from `memory_recall` and can be aged out by `memory_compact`. Configuring curator `categories` routes captures into `<notesDir>/<category>/` by tag so a large `shared/notes/` stays browsable, and `memory_capture` accepts an explicit `category` for one call.
7. Frontmatter `expires` is exposed as an `expired` flag on reads and search hits; expired notes are not deleted automatically.
8. `wiki_search` reports `fused` and `semantic` so callers can tell when a semantic ranking was fused; failures fall back to the lexical ranking unchanged.
9. `memory_capture` and `memory_correct` accept optional `source_session`, `commit`, and `verified` provenance fields.

`tool-memory-vector` ships disabled because it requires an external embeddings endpoint. It adds one tool when enabled. All git commits are local; nothing pushes.

The default model surface is 12 tools: seven core filesystem tools, four curator tools, plus `wiki_graph`. Enabling `advancedTools` on the filesystem and graph rows restores `wiki_index`, `wiki_graph_audit`, and `wiki_graph_page` (15 tools) without removing any capability.

<a id="model-experience"></a>
## Model Experience

Indirectly, through each inserted row's package, which owns that row's model-facing behavior.

#### KV Cache effect

The bundle itself adds no request prefix; each inserted row's package owns any cache effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Scope, queue locks, and version checks are advisory: writers outside the waterfall (shell, Obsidian, other processes) bypass them; atomic rename and `baseVersion` bound the damage.
- Write scope is partition-only: every agent can read the whole vault, including other agents' namespaces.
- `tool-memory-vector` needs an external embeddings endpoint; enabling it sends note content to that endpoint.
- `wiki_restore` records a forward commit for notes under the bundle's `shared/` and `agents/` prefixes; external writers outside the tool waterfall still bypass that audit trail.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
