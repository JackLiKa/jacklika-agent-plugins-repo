# MCP server

`@jacklika/dsh-memory-mcp` exposes the vault over standard MCP stdio transport so any MCP client (Claude Code, Cursor, an Obsidian bridge, or dsh's own `dsh-mcp-client`) can read and write notes without the dsh plugin stack.

## Run

```sh
node packages/memory-mcp/src/server.mjs --vault /path/to/vault [--max-link-depth N] [--notes-dir DIR]
```

`--vault` defaults to `<cwd>/.plugins/memory/` (or `DSH_MEMORY_VAULT` when set) to match the dsh-memory Bundle default, and `--notes-dir` — the `memory_capture` shared zone — defaults to `shared/notes`, the memory-curator default. The server has no build step.

## Client configuration

```json
{
  "mcpServers": {
    "memory": {
      "command": "node",
      "args": ["/path/to/jacklika-agent-plugins-repo/packages/memory-mcp/src/server.mjs", "--vault", "/path/to/vault"]
    }
  }
}
```

## Surface

- Tools: `wiki_read`, `wiki_search`, `wiki_write`, `wiki_graph` — same tool names and `baseVersion` conflict errors as the dsh tools. The shared search envelope is `{ hits, total, truncated, fused, semantic }`; each hit carries `id`, `title`, `score`, `backlinks`, and `expired`. MCP `wiki_search` is intentionally the simpler AND keyword match sorted by note id: `fused` is always `false`, `semantic` is always `unavailable`, and `score` is `0`. The layered ranking, phrase bonus, graph boost, and semantic fusion live in the DSH tool. MCP `wiki_write` returns `{id, mode, bytes, version, created?, updated?}`: the `version` is the same SHA-1 fingerprint `wiki_read` reports, so callers can chain `baseVersion` writes without a separate read; `created` and `updated` are returned when the note frontmatter carries them. The `title` field returned by `wiki_search` and `wiki_graph` follows the same fallback as the dsh tools: `frontmatter.title` first, then the first Markdown `# heading`, then the id without extension. The layered BM25/phrase/graph/semantic ranking lives in `@jacklika/dsh-tool-memory-filesystem`; the MCP server keeps its dependency footprint to `js-yaml` and the shared time helper. `wiki_read` returns the same `mtime` + `modifiedExternally` fields as the dsh tool, and `wiki_write` normalizes `created`/`updated` frontmatter timestamps the same way (default Asia/Shanghai; `DSH_MEMORY_TIMEZONE` selects another IANA zone). `wiki_read`/`wiki_graph` resolve `[[link]]` targets with the same Obsidian-style semantics as the dsh tools: exact vault-relative path, then path suffix, then basename match, choosing the fewest path segments then the lowest id on ambiguity. `memory_capture` mirrors the dsh curator tool's return fields — `{written, id, mode, conflict, version, created?, updated?}` — minus `committed`, which requires memory-git, and minus `scope`, which requires an agent namespace MCP does not have; with no approval channel it fails closed on a conflict exactly as the dsh tool does headless (`written: false`, `conflict: true`, a reason pointing at `conflictPolicy: 'skip'`), so a capture that writes without `requireExisting` is always a full-note overwrite; `requireExisting: true` declares an update instead — it replaces the body of a note that must already exist with the complete current summary by default (pass `mode: 'append'` explicitly to retain the old body for additive material) and fails rather than creating a missing one, with no approval needed, and `wiki_write` accepts the same flag. Note ids reject backslashes, and failures name the vault-relative id without embedding host paths.
- `memory_correct(id, baseVersion, summary, details?, tags?)` mirrors the dsh correction tool: read the exact id first, then replace its complete current body only if the version still matches. MCP does not report `committed`. `memory_capture` checks exact target existence and full-vault exact-title matches independently of capped broad search; multiple same-title notes without an explicit id remain ambiguous.
- `memory_forget(id, baseVersion)` moves a note to `archive/<original-relative-path>` after checking its current version. The new id can be read directly. Ordinary search and graph results exclude the archived note.
- Resources: `note:///<id>` via `resources/list` / `resources/read`.

## What it guarantees — and what it does not

- Each MCP process serializes its own requests. Cooperating MCP and dsh writers additionally acquire the same per-note vault lock; a held lock times out without modifying the note. MCP does not autonomously reclaim stale lock directories.
- Direct filesystem editors bypass the lock. `baseVersion` rejects modifications visible before the guarded write; it cannot make uncoordinated external edits transactional. Atomic rename prevents partially written contents.
- It does not run `memory-git`; commit the vault externally or use the dsh path for history.

## Client verification and troubleshooting

| Check | Expected result |
|---|---|
| Start the process on Node.js from the supported version range | The client can initialize the stdio connection. Launch the server from the client rather than treating its stdin and stdout as an interactive terminal. |
| Use absolute paths for the server script and `--vault` | The client reads the intended Vault even when its working directory differs from the terminal. Point at a separate disposable Vault for write tests. |
| List tools and resources, then read a known note | The expected tools are present, note resources use `note:///<id>`, and the returned note id matches the file in the configured Vault. |
| Check an update against the version returned by `wiki_read` | A successful guarded write returns a new version. A conflict needs a re-read and reconciliation before retrying. |
| If a write times out | Inspect existing writers and the note before retrying. MCP never automatically reclaims stale lock directories. Coordinate with the Vault operator before manually clearing a lock. |
| If you need commit or restore history | Use the dsh Bundle with memory-git, or maintain Git history separately. The MCP server only performs filesystem operations. |
