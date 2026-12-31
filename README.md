# jacklika-agent-plugins-repo

DeepSeek Harness plugin suite: the memory vault chain plus future plugin packs. See [docs/](docs/README.md) ([中文](docs/README.zh.md)) for suite-level documentation.

## Packages

| Package | Role |
|---|---|
| `@jacklika/dsh-tool-memory-filesystem` | `memory_runtime_info` / `wiki_read` / `wiki_search` / `wiki_write` / `wiki_history` / `wiki_restore` / `memory_forget` tools over an Obsidian-compatible Markdown vault; `wiki_index` is behind `advancedTools` |
| `@jacklika/dsh-tool-memory-graph` | `wiki_graph` link-graph queries over the vault |
| `@jacklika/dsh-tool-memory-vector` | `wiki_semantic_search` embedding search (needs an OpenAI-compatible endpoint) |
| `@jacklika/dsh-memory-scope` | Rewrites `wiki_write` ids into per-agent `agents/<key>/` namespaces |
| `@jacklika/dsh-memory-queue` | Serializes writes with a cross-process `mkdir` lock |
| `@jacklika/dsh-memory-git` | Commits `shared/` writes to the vault's own git repo |
| `@jacklika/dsh-memory-curator` | `memory_recall` / `memory_capture` / `memory_correct` / `memory_compact`, with tag-driven category routing |
| `@jacklika/dsh-memory-anchor` | Per-turn auto-capture notes driven by the session event feed |
| `@jacklika/dsh-memory` | Profile bundle mounting the whole chain in waterfall order |
| `@jacklika/dsh-memory-mcp` | Standalone MCP stdio server exposing the vault to any MCP client (single-writer semantics) |
| `@jacklika/dsh-memory-time` | Shared Vault timestamp formatter |
| `@jacklika/dsh-todo-anchor` | Optional session to-do anchoring |

### LLM providers

| Package | Role |
|---|---|
| `@jacklika/dsh-devin-bridge` | Mounts Devin Connect as the `devin` route: bundled 45-model catalog, Devin CLI `credentials.toml` or a configured token, reasoning-effort mapping, image input |
| `@jacklika/dsh-llm-qoder` | Mounts the local `qodercli` as the `qoder` and `qoder-byok` routes: live CLI catalog, warm per-session inner sessions, image input, provider cache-token buckets |

Both are forks of third-party plugins, absorbed with upstream attribution and an itemized local-change list in each package README. Neither is a Bundle member: a profile mounts them on demand, and each rides an external CLI login (`devin auth login`, `qodercli`) instead of a dsh-side credential.

See the [complete package index](docs/README.md#package-index) for each package’s documentation.

## Recent releases

- **0.1.7-rc.45** — default tool surface is layered: 12 tools by default, management tools behind `advancedTools`, sparse keyword-graph defaults, `DSH_MEMORY_VAULT`/`DSH_MEMORY_TIMEZONE`, and DSH/MCP conformance coverage. Also includes the queue, namespace, and commit-subject hardening from this cycle.
- **0.1.7-rc.44** — `memory_forget` now commits archive moves of notes that were never tracked by git: the old path matches no index entry after the move, so the archive copy stayed uncommitted while the tool reported failure. Also includes rc.43's governance work.
- **0.1.7-rc.43** — two-tier memory governance (`docs/governance.md`) plus the levers it needs: `wiki_graph`/`wiki_graph_page` accept `includeKeyword` (defaulted by `keywordEdges`), `memory_compact(scope: "stale")` reads explicit links only, and `memory_capture` accepts `supersedes: [ids]` to consolidate duplicate notes into one canonical note.
- **0.1.7-rc.42** — verified on DeepSeek Harness `0.2.2-rc.5`. The nested-dispatch tools detect the 0.2.2 batch `ctx.tools.execute` contract by its `setExecutor` method, so one build still runs on the 0.1.7/0.2.0 lines; 0.2.2 compositions must also mount a tool executor (`-native` or `-ptc`). Peer window: `>=0.1.7-rc.1 <0.3.0-0 || >=0.2.0-rc.1 <0.3.0-0 || >=0.2.2-rc.1 <0.3.0-0`, Cordis `>=4.0.4 <4.2.0-0`.
- **0.1.7-rc.41** — `memory_capture` can route shared notes into category subdirectories. Configure curator `categories` as `<category>` → `<tags>`, or pass `category` on one call; unmatched captures keep the flat layout and an explicit `id` still wins. New read-only `wiki_index(under?, maxNotes?, includeTags?)` lists the vault grouped by directory and frontmatter tag, bounded by `maxIndexNotes` with an explicit `truncated` flag.

## Skills

| Skill | Role |
|---|---|
| `skills/memory-vault` | Teaches agents the vault workflow: when to read/write, safe `baseVersion` writes, namespace semantics, linking conventions |

Mount it through `skill-filesystem` in a profile `cordis.patch.yml`:

```yaml
- id: skill-filesystem
  config:
    customSkillDirs: ['/path/to/jacklika-agent-plugins-repo/skills']
```

## Three-layer robustness

The suite is designed as three complementary layers:

- **Skill** (`skills/memory-vault`): teaches the model *how and when* to use memory — read-before-write, `baseVersion` conflict retry, `shared/` versus `agents/<key>/` placement.
- **Tool calling** (`@jacklika/dsh-tool-memory-*` + `dsh-memory-*`): native dsh tools with queue locking, per-agent namespaces, atomic writes, and git history on `shared/`.
- **MCP** (`@jacklika/dsh-memory-mcp`): the same vault over standard stdio MCP for non-dsh clients — one server process owns all writes.

All paths converge on one local Markdown vault; there is no network listener and no telemetry.

## Default tool surface

The default Bundle exposes 12 tools: the core filesystem read/write/history tools, four curator tools, and `wiki_graph`. Management tools (`wiki_index`, `wiki_graph_audit`, `wiki_graph_page`) are available through `advancedTools: true` on the filesystem or graph row; the Bundle keeps all of them, but does not spend model context on them by default. The Bundle also enables keyword graph edges with sparse defaults (`keywordMaxDocFraction: 0.5`, `keywordEdgeTopK: 8`). See [capability layers](docs/architecture.md#capability-layers) for the full default/opt-in map.

## Install

The formal entry is the Bundle package, not the monorepo root:

```sh
dsh plugin --profile memory add @jacklika/dsh-memory@0.1.7-rc.45
dsh --profile memory --dump-config
```

The Bundle installs all seven runtime members and must follow `@deepseek-ai/dsh-base`; the Profile also needs an application layer. The suite is published on npm under the `@jacklika` scope; installing from a checkout is equally supported: run `pnpm build`, then pass an absolute path to `packages/memory` — see [Private and local installation](docs/usage.md#private-and-local-installation). `pnpm test:profile` remains the reproducible tarball-level installation test. See [Install and use](docs/usage.md) for registry, private, and local paths, PowerShell, Skill, enable/disable, and uninstall instructions, and [Compatibility](docs/compatibility.md) for exact verified versions.

## Develop

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm test:pack
pnpm test:profile
pnpm bench:tools
```

New plugins: add a directory under `packages/`, name it `@jacklika/dsh-<name>`, export `name`/`inject`/`Config`/`apply`, and register a `paths` alias in `tsconfig.base.json`.
