# Memory governance

A standard lifecycle for a long-lived vault: what is transient, what is curated, how notes are promoted, consolidated, and retired, and which tools enforce each step. The Vault is the durable record; this document is the policy the tools assume.

## Why this exists

A vault with no policy grows in three directions at once: per-turn captures accumulate unbounded, the same conclusion gets written again under a new title, and derived keyword edges outnumber real links until graph queries stop carrying signal. The suite already ships the mechanisms to prevent each one; this page states how they are meant to be combined.

## Two tiers

| Tier | Location | Written by | Read by | Retention |
|---|---|---|---|---|
| Working memory | `shared/notes/auto-capture/<session>.md` | `memory-anchor` after every turn | direct `wiki_read` / session replay | last N sessions only |
| Curated memory | `shared/notes/<category>/<slug>.md` | `memory_capture`, `memory_correct` | `memory_recall`, `wiki_search`, `wiki_index`, `wiki_graph` | until superseded or retired |
| Private memory | `agents/<key>/` | `memory_capture` with `scope: private` | the owning agent namespace | follows the same rules |
| Retired memory | `archive/<original id>` | `memory_forget`, `memory_compact` | direct `wiki_read` only | retained in the vault git history |

Working memory is evidence, not knowledge. Anything another session must rely on is promoted into curated memory by a deliberate `memory_capture`; recall hides working memory so bookkeeping never crowds out conclusions.

## Lifecycle

1. **Transient** — a turn ends; `memory-anchor` appends one section to the session's auto-capture note. No classification, no categories.
2. **Promoted** — at the end of significant work, `memory_capture` writes a stable conclusion with `title`, `tags`, and a `category`. The id is derived from the title, so the same title updates the same note.
3. **Revised** — when a conclusion changes, `memory_correct` replaces the note body under its current `baseVersion`; `memory_capture` with `requireExisting: true` is the same operation without a read round-trip. Never add a second note for a changed conclusion.
4. **Consolidated** — when several notes describe one topic, write one canonical note with `supersedes: [old ids]`. The capture archives each listed note after the new note commits, and records the ids in frontmatter.
5. **Retired** — notes that are no longer true and have no replacement are archived with `memory_forget`; unlinked stale notes are archived by `memory_compact` with `scope: "stale"`.

## Write rules

- Search before writing: `memory_recall` first; if a note already covers the topic, revise it instead of adding a sibling.
- One conclusion per note. Long reports belong in the repository, not in the Vault; the Vault keeps the decision and a pointer.
- Use `category` for a stable home, and let `categories` route by tag when the caller has no explicit category.
- Archive, never delete. `archive/` is excluded from search and graph results but stays readable and committed.
- Prefer explicit `[[links]]` over shared vocabulary for navigation; keyword edges are a discovery aid, not a structure.

## Retention policy

| Content | Rule | Enforced by |
|---|---|---|
| Working memory | keep the most recent 10 sessions, archive the rest | `autoCaptureCompact.keepSessions` + `memory_compact` |
| Curated memory | keep until superseded, corrected, or retired | `memory_correct`, `supersedes`, `memory_forget` |
| Stale unlinked notes | archive after 90 days without inbound links | `memory_compact` with `scope: "stale"` |
| Retired notes | keep in `archive/` and in git, never delete | `memory_forget` |

## Maintenance cadence

| When | Action |
|---|---|
| Every task | `memory_recall`, then one `memory_capture`/`memory_correct` at the end |
| Monthly | preview `memory_compact` with `dryRun: true`, then run the real pass; review `wiki_index` categories and tags |
| Monthly | review `wiki_graph` with `includeKeyword: false` for link structure, and with keyword edges on only for discovery |
| Quarterly | review the `categories` map and retire notes whose decisions no longer hold |

`wiki_index` is a management tool; set `advancedTools: true` on the filesystem row to use it for the monthly review. The Bundle ships the sparse graph settings shown below by default; the profile example keeps them explicit.

## Configuration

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

`memory_compact` archives working memory and stale unlinked notes. Stale compaction reads explicit links only, so it never depends on the size of the derived keyword graph.

## Health metrics

| Metric | Healthy sign | Action when it drifts |
|---|---|---|
| `wiki_index` total | grows with decisions, not with sessions | archive working memory, consolidate duplicates |
| Working-to-curated ratio | well under half | lower `keepSessions`, review capture discipline |
| Graph edges with keyword edges off | tens to low hundreds | split categories or retire dead notes |
| Graph edges with keyword edges on | an order of magnitude above link edges is expected | raise `keywordMaxDocFraction`, lower `keywordEdgeTopK` |
| Duplicate titles in one category | none | merge with `supersedes` |

## Failure modes this policy addresses

- A per-turn note per session with no ceiling: bounded by `keepSessions` and the archive pass.
- A new note per revision: replaced by `memory_correct` and `supersedes`.
- A graph dominated by vocabulary: keyword edges are optional per call, filterable per config, and excluded from maintenance passes.
- A maintenance pass that fails on its own input: stale compaction asks for link edges only, so a dense keyword graph cannot push the nested result past the tool-result limit.
