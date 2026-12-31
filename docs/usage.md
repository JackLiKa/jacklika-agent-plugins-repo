# Install and use the memory suite

The installable entry is `@jacklika/dsh-memory`. The repository root is a private pnpm workspace and is not a Bundle; do not pass the GitHub repository root to `dsh plugin add`.

Full tool and configuration reference: [reference.md](reference.md).

## Registry installation

The suite is published on npm under the `@jacklika` scope. Install the Bundle into an existing or new Profile:

```sh
dsh plugin --profile memory add @jacklika/dsh-memory@0.1.7-rc.45
```

The Bundle carries all seven member packages as runtime dependencies. Do not install them one by one. Keep `@deepseek-ai/dsh-base` before the memory Bundle and add an application layer such as `@deepseek-ai/dsh-headless` or `@deepseek-ai/dsh-web-app`. Inspect the effective order with:

```sh
dsh --profile memory --dump-config
```

The expected memory order is `memory-scope`, `memory-queue`, `memory-git`, `tool-memory-filesystem`, `tool-memory-graph`, then the disabled `tool-memory-vector`.

Use the Web **Plugins** page or the `plugin_manager` tool to disable and re-enable the installed Bundle. A Profile patch replaces a targeted row's complete `config`; include every config value that deployment needs.

Uninstall through the official package command:

```sh
dsh plugin --profile memory remove @jacklika/dsh-memory
```

Uninstall removes package code and Bundle selection, not `<workspace>/.plugins/memory/` or an explicitly configured Vault.

## Private and local installation

Installing from a checkout is also supported for unreleased changes or offline setups, with no registry step:

```sh
pnpm install --frozen-lockfile
pnpm build
dsh plugin --profile memory add /absolute/path/to/jacklika-agent-plugins-repo/packages/memory
```

Pass an absolute path, and point it at the **Bundle** package — never the repository root. Only the spelling differs per platform:

| Platform | Path to pass |
|---|---|
| macOS / Linux | `/home/me/src/jacklika-agent-plugins-repo/packages/memory` |
| Windows (PowerShell) | `C:\src\jacklika-agent-plugins-repo\packages\memory` |
| Windows (forward slashes are also accepted) | `C:/src/jacklika-agent-plugins-repo/packages/memory` |

Quote the path when it contains spaces.

`pnpm build` comes first: `lib/` is gitignored, and the Bundle's `main` and `types` entries live there. Re-run `pnpm build` after editing sources; the Profile itself needs no reinstall.

The Profile records the Bundle as a `link:` dependency — a directory junction on Windows, a symbolic link on POSIX — so the checkout must stay at the path you passed. Everything else behaves like a registry installation:

```sh
dsh --profile memory --dump-config
dsh plugin --profile memory remove @jacklika/dsh-memory
```

Do not pass a member package such as `packages/tool-memory-filesystem` on its own. It declares no `dsh.bundle`, so `dsh plugin` installs it as a plain dependency and it contributes no Profile layer.

### Why a Bundle tarball alone is not enough

`pnpm pack` rewrites the Bundle's `workspace:*` member dependencies into exact versions. Those members are unpublished, so installing the tarball alone asks a registry for them and fails with `ERR_PNPM_FETCH_404`; `dsh plugin` then restores the Profile manifest and lockfile. Distribute a tarball through a private registry, or install from the checkout path above.

### Private registry

To install on several machines from your own registry, publish all packages to a private registry and point the Plugin Manager at it. Harness asks a registry outside its configured set alone, so a private registry never falls through to a public one. Set `registry` on the `plugin-manager` row; authentication comes from pnpm's own configuration (`.npmrc`):

```yaml
- id: plugin-manager
  config:
    registry: 'https://npm.example.internal/'
```

Then install by name and version as in [Registry installation](#registry-installation).

## Packed tarball verification

The repository builds and packs every package, checks tarball contents, and installs the packed Bundle in a directory with no source-workspace links:

```sh
pnpm install --frozen-lockfile
pnpm test:pack
pnpm test:profile
```

PowerShell uses the same commands:

```powershell
pnpm install --frozen-lockfile
pnpm test:pack
pnpm test:profile
```

`pnpm pack:all` writes tarballs to `artifacts/packages/` by default. `test:profile` is the reproducible local installation path: it supplies temporary pnpm overrides that point the packed Bundle at the local member tarballs, runs the real `dsh plugin` command, verifies `--dump-config`, uninstalls, and confirms Vault preservation. A published Bundle resolves its members from the registry instead.

## Configure the Vault

The Bundle patch sets `vaultRoot: '.plugins/memory'`, so every call uses `<session workspace>/.plugins/memory/` unless overridden. A relative `vaultRoot` is anchored at that workspace; an absolute path selects a shared Vault. Paths with spaces and non-ASCII characters are supported through Node's path APIs. To move the vault back to the per-plugin default, override every row that resolves `vaultRoot`:

```yaml
- id: tool-memory-filesystem
  config:
    vaultRoot: '.dsh/memory'
    extensions: ['.md']
    maxLinkDepth: 1
    maxSearchResults: 20
    indexHiddenDirs: false
- id: tool-memory-graph
  config:
    vaultRoot: '.dsh/memory'
- id: memory-queue
  config:
    vaultRoot: '.dsh/memory'
    crossProcessLock: true
    laneArgument: id
- id: memory-git
  config:
    vaultRoot: '.dsh/memory'
    prefixes: ['shared/']
    nestedRepo: init
# tool-memory-vector is disabled by default; include it only when enabled.
- id: tool-memory-vector
  config:
    vaultRoot: '.dsh/memory'
```

Set `DSH_MEMORY_VAULT` to an absolute path to override the Bundle's default `.plugins/memory` for every memory row at once. This is the shortest cross-project or shared-vault configuration. `DSH_MEMORY_TIMEZONE` selects the IANA zone used for generated timestamps (default `Asia/Shanghai`). If you prefer per-row configuration, set the same absolute `vaultRoot` on every plugin that resolves it: `tool-memory-filesystem`, `tool-memory-graph`, `tool-memory-vector` (if enabled), `memory-queue`, and `memory-git`. Otherwise the queue lock directory, graph index, and git commits stay in the per-workspace default and the shared Vault becomes inconsistent.

```yaml
- id: tool-memory-filesystem
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
    extensions: ['.md']
    maxLinkDepth: 1
    maxSearchResults: 20
    indexHiddenDirs: false
- id: tool-memory-graph
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
- id: memory-queue
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
    crossProcessLock: true
    laneArgument: id
- id: memory-git
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
    prefixes: ['shared/']
    nestedRepo: init
# tool-memory-vector is disabled by default; include it only when enabled.
- id: tool-memory-vector
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
```

The Bundle's default `.plugins/memory/` keeps the vault inside the project workspace so it travels with the project. Open `.plugins/memory/` directly in Obsidian as the vault root (not the project root, because Obsidian hides dot-directories such as `.plugins/` from its file explorer and graph). The directory is created on first write and is gitignored by default:

```yaml
- id: tool-memory-filesystem
  config:
    vaultRoot: '.plugins/memory'
    extensions: ['.md']
    maxLinkDepth: 1
    maxSearchResults: 20
    indexHiddenDirs: false
- id: tool-memory-graph
  config:
    vaultRoot: '.plugins/memory'
- id: memory-queue
  config:
    vaultRoot: '.plugins/memory'
    crossProcessLock: true
    laneArgument: id
- id: memory-git
  config:
    vaultRoot: '.plugins/memory'
    prefixes: ['shared/']
    nestedRepo: init
# tool-memory-vector is disabled by default; include it only when enabled.
- id: tool-memory-vector
  config:
    vaultRoot: '.plugins/memory'
```

If you previously installed Bundle versions `0.1.7-rc.5` or older, the default vault was `<workspace>/.dsh/memory/`. After upgrading, move existing notes into `.plugins/memory/` (for example `mv .dsh/memory .plugins/memory`), or override every `vaultRoot` back to `.dsh/memory/` in your Profile patch.

## Memory curator workflow

The Bundle includes `memory-curator`, which exposes four high-level tools; `memory_forget` is registered by `tool-memory-filesystem` and shown with them here. They register automatically, but the model will not call them on its own unless the `memory-vault` skill is mounted (see [Mount the Skill separately](#mount-the-skill-separately)).

- `memory_recall(query)` — Call this at the start of a development task. It searches the vault for prior notes so the agent can build on existing knowledge instead of asking the user to repeat context. Its `total` reports every vault-wide match even when the returned hit list is capped, and `truncated` is `true` whenever a cap (the search layer's or recall's own 20-hit presentation cap) cut the list, so the model knows when to narrow a query. Per-turn auto-capture notes from `memory-anchor` are hidden from the hit list and subtracted from `total`, so bookkeeping never crowds out curated knowledge.
- `memory_capture(title, summary, ...)` — Call this at the end of a significant task. It derives a stable note id from the title, checks for conflicting notes, asks for your approval if one exists, and writes the captured knowledge to the shared curated zone. Pass `requireExisting: true` to update the exact derived or explicit `id` of a note that must already exist (it will not redirect to another note with the same title): it replaces the old body with the complete current summary by default, without asking for approval, and fails instead of silently creating a new note. Pass `mode: 'append'` explicitly only for additive material; the old body remains visible. Capture checks exact target existence and full-vault exact-title matches independently of broad keyword result caps; multiple same-title notes without an explicit id fail closed instead of selecting one.
- `memory_correct(id, baseVersion, summary, details?, tags?)` — To correct a conclusion, first call `wiki_read` on the exact note, then supply its `id`, `version` as `baseVersion`, and the complete new summary. A missing or changed note fails; old body text is replaced, while omitted metadata survives. It never appends or guesses a target by title.
- `memory_forget(id, baseVersion)` — Registered by `tool-memory-filesystem`: archive one curated note under `archive/<original id>`. The move is committed by `memory-git`, the note stays readable by id, and search/graph exclude it by default. A stale version fails closed.
- `memory_compact(scope?, maxAgeDays?, keepSessions?, dryRun?)` — Maintenance pass. `scope: 'auto-capture'` archives old per-turn captures beyond `keepSessions`; `scope: 'stale'` archives notes older than `maxAgeDays` with no inbound `[[links]]`. It reads explicit link edges only, so a dense keyword graph cannot inflate the pass. `dryRun: true` previews the selection.

`memory_capture` also accepts `supersedes: [ids]`: after the new note commits, each listed note is archived with `memory_forget` and the new note records the ids in frontmatter — the supported way to consolidate several reports into one canonical note. `memory_capture` defaults to `scope: shared`, which lands under `shared/notes/` and is committed by `memory-git`. Use `scope: private` when the note should stay inside the current agent namespace (`agents/<key>/`).

To keep a large `shared/notes/` browsable, configure curator `categories` as `<category>` → `<tags that select it>` and a capture whose tags match the first entry lands in `shared/notes/<category>/<slug>.md`; unmatched captures stay flat, so enabling categories never moves an existing note. Pass `category` on one `memory_capture` call to file it explicitly. The read-only `wiki_index` tool lists the vault grouped by directory and tag; enable it with `advancedTools: true` on the filesystem row (a profile row patch replaces that row's whole config, so repeat its other keys):

```yaml
- id: memory-curator
  config:
    categories:
      acceptance: [acceptance, rc31]
      audit: [audit, security]
      design: [design, rfc]
```

If a conflict is found and the deployment has no approval service (for example in CI), `memory_capture` fails closed by default. Set `conflictPolicy: skip` in the plugin config or on the individual call to let it silently skip instead.

Use `agentKey` for a stable private namespace across sessions:

```yaml
- id: memory-scope
  config:
    agentKey: 'main'
```

An empty `agentKey` derives `agents/<session id>/`; a configured key writes under `agents/<agentKey>/`. A session id that is not a safe path segment maps to a hashed `~<readable>-<hash>` namespace so different spellings cannot collide. Paths beginning with `shared/` are not rewritten and are committed by `memory-git` by default.

Note that `memory-scope` provides **path namespace isolation** only — it prevents different agents from accidentally writing to the same note id. It does **not** control git commit scope. By default, `memory-git` commits both `shared/` and `agents/` writes (its `prefixes` default is `['shared/', 'agents/']`), so private-namespace notes still appear in the shared Vault git history. To exclude agent-scoped notes from git, override the git plugin's `prefixes` to commit only shared notes:

```yaml
- id: memory-git
  config:
    prefixes: ['shared/']
```

`memory-git.nestedRepo` defaults to `init`, which creates a Vault-local repository and never joins a parent repository. `inherit` selects the nearest parent repository; `own` requires `<vault>/.git`. The plugin never changes global Git configuration and never pushes.

## Mount the Skill separately

Installing tools does not install agent guidance. Mount `skills/memory-vault` through the existing `skill-filesystem` row.

POSIX path:

```yaml
- id: skill-filesystem
  config:
    customSkillDirs: ['/home/me/src/jacklika-agent-plugins-repo/skills']
```

Windows YAML path (forward slashes avoid backslash escaping):

```yaml
- id: skill-filesystem
  config:
    customSkillDirs: ['C:/src/jacklika-agent-plugins-repo/skills']
```

An invalid directory is diagnosed by `skill-filesystem`; it does not affect installation of the memory tools.

## Vector search

Vector search is disabled in the Bundle. Enable it only with an explicit HTTP(S) endpoint and model:

```yaml
- id: tool-memory-vector
  disabled: false
  config:
    vaultRoot: '.plugins/memory'
    endpoint: 'http://127.0.0.1:11434/v1/embeddings'
    model: 'nomic-embed-text'
    apiKeyEnv: 'DSH_MEMORY_EMBEDDING_API_KEY'
    requestTimeoutMs: 30000
```

Keep the key in the named environment variable. It is sent only as the endpoint's Bearer token and is not written to the Vault, Git, or error messages.

## Manual usability smoke test

The automated gates cover correctness, concurrency, packaging, and Profile composition; only a live session proves the model can actually use the chain. Run this once in the desktop app after installing the Bundle and restarting.

The `desktop` Profile is owned by the Electron app — the CLI refuses to boot, `--dump-config`, or manage it — so add the Bundle through the Web **Plugins** page, not `dsh plugin`.

| Ask the agent | Then confirm |
|---|---|
| Write a note `shared/notes/x.md` | `<workspace>/.plugins/memory/shared/notes/x.md` exists, and `git -C <vault> log --oneline` shows a `wiki_write` commit authored by `dsh-memory-git` |
| Write a private note `daily/x.md` | Lands under `<vault>/agents/<session id>/daily/x.md`; `memory-git` commits `agents/` by default, so set `prefixes: ['shared/']` to exclude it |
| Read the note and follow its `[[links]]` | `wiki_read` returns the linked notes in `linkedNotes` |
| Search the vault / show the link graph | `wiki_search` returns a capped hit list plus `total` and `truncated`; `wiki_graph` returns nodes and edges with separate `truncated`/`edgesTruncated` caps, and `includeKeyword: false` returns explicit `[[link]]` edges only |
| See how the vault is organized | Enable `advancedTools` on the filesystem row, then `wiki_index` lists ids and titles grouped by directory and frontmatter tag, capped by `maxIndexNotes` and reported through `truncated` |

`<vault>` defaults to `<session workspace>/.plugins/memory/`. Mount `skills/memory-vault` separately (`customSkillDirs`) or the model will not know the read-before-write and `baseVersion` conventions.

## Observability

The memory suite emits structured runtime diagnostics through the Cordis logger (`ctx.logger`) when the deployment enables the corresponding log level. No metrics, tracing, or telemetry are collected; observability is local logs plus the built-in audit trail.

- `debug` — emitted by `memory-queue` (lock acquire/release, stale-lock reclaim or refusal, timeout), `memory-git` (git command invocations and `index.lock` retries), `memory-scope` (id rejection, namespace rewrite, passthrough), and `memory-curator` (recall filter counts and capture target/conflict decisions).
- `warn` — emitted on registration failures (any plugin), `memory-queue` lock timeouts, `memory-git` git/command failures, `memory-anchor` auto-capture failures, and `tool-memory-filesystem`/`tool-memory-graph` skips of unreadable vault entries.
- Audit trail — `memory-git` commits every matching `wiki_write` to `<vault>/.git` with the note id as the commit subject, and `memory-anchor` writes per-turn `auto-capture` notes under `shared/notes/auto-capture/`. These two artifacts provide a durable timeline of what changed and when.

Enable runtime logs by configuring the DSH/Cordis log level to `debug` in your Profile. The suite intentionally does not log note body content; only ids, counts, version fingerprints, and error messages are recorded.

## Troubleshooting

| Symptom | Action |
|---|---|
| Bundle is not recognized | Install `@jacklika/dsh-memory`, not the repository root; verify its packed `package.json` contains `dsh.bundle.patch`. |
| A member package installs but adds no Profile layer | Pass `packages/memory`, not `packages/tool-memory-filesystem`; a package without `dsh.bundle` is a plain dependency. |
| Bundle install cannot resolve a member package | Install a published Bundle version whose members exist on the registry, or install from a checkout ([Private and local installation](#private-and-local-installation)). |
| `lib/index.js` is missing | Run `pnpm build`; use `pnpm test:pack` before publishing. |
| Peer version mismatch | Use a Harness release inside the bounded range declared in [compatibility.md](compatibility.md); do not suppress the peer check. |
| Git is missing | Install Git and ensure `git --version` works on `PATH`, or omit `memory-git` from a custom Bundle. |
| Git identity error | The plugin supplies command-local identity with `git -c`; it never edits global config. Inspect the surfaced Git error. |
| Vault permission error | Select a writable `vaultRoot`; tools return a structured vault-relative error (for example `cannot read note "x.md": permission denied`), and scans skip unreadable entries with a `warn` log instead of failing outright. |
| Lock timeout | Check for another active writer. A same-host stale lock is reclaimed only after unchanged heartbeat evidence and a dead PID; a foreign-host owner is left for timeout unless `reclaimForeignLocks` is enabled or the operator confirms that host is gone and clears the lock. |
| Skill is absent | Verify `customSkillDirs` points to the directory containing `memory-vault/SKILL.md`; restart a non-HMR Profile. |
| Vector endpoint error | Verify HTTP(S) URL, model, environment-variable key, timeout, and OpenAI-compatible `data[].embedding` response. |

## Upgrade and recovery checklist

1. Before an upgrade, record the active Profile, Bundle version, and Vault root. Back up the Markdown files, attachments, and the Vault's own Git history while writers are idle. Keep the backup outside the active Vault so it does not enter search results.
2. Compare the installed Harness and Cordis versions with [the verified compatibility window](compatibility.md). Pin the Bundle version when reproducibility matters. In particular, Harness 0.2.2 profiles need a tool executor as well as the base and application layers.
3. Test the upgrade against an isolated copy of the Profile and Vault. Run the [manual smoke test](#manual-usability-smoke-test). Confirm the resolved Vault location with `memory_runtime_info` before creating a note.
4. In that isolated Vault, verify indexing, private and shared paths, the post-write version returned by `wiki_write`, and `wiki_history` where Git is enabled. A successful write and a successful commit are distinct. Inspect the result and Git status before retrying a write whose commit failed.
5. To recover from a version conflict, read the exact note again, reconcile with the new body, then retry against its current `baseVersion`. To recover an older committed body, inspect history and use `wiki_restore` through the write queue. Treat direct filesystem edits as external writes, since they bypass the queue.
6. If an upgrade fails, stop the affected writers, restore the prior Profile and Bundle versions, and verify the resolved Vault root. Restore Vault data from backup only when necessary, after preserving any newer changes. Re-run the smoke test before resuming normal writes.
