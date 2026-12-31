# MCP server

`@jacklika/dsh-memory-mcp` 通过标准 MCP stdio 传输把 vault 暴露给任何 MCP 客户端（Claude Code、Cursor、Obsidian 桥接，或 dsh 自带的 `dsh-mcp-client`），无需 dsh 插件栈即可读写笔记。

## 运行

```sh
node packages/memory-mcp/src/server.mjs --vault /path/to/vault [--max-link-depth N] [--notes-dir DIR]
```

`--vault` 默认 `<cwd>/.plugins/memory/`（未传时可用 `DSH_MEMORY_VAULT` 覆盖），与 dsh-memory Bundle 默认保持一致；`--notes-dir`（`memory_capture` 的共享策展区）默认 `shared/notes`，与 memory-curator 默认一致。server 无构建步骤。

## 客户端配置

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

## 暴露面

- 工具：`wiki_read`、`wiki_search`、`wiki_write`、`wiki_graph`——与 dsh 工具同名，含 `baseVersion` 冲突报错。双方共享搜索信封 `{ hits, total, truncated, fused, semantic }`，每条命中携带 `id`、`title`、`score`、`backlinks` 与 `expired`。MCP 版 `wiki_search` 有意采用更简单的 AND 关键词匹配、按笔记 id 排序：`fused` 恒为 `false`，`semantic` 恒为 `unavailable`，`score` 恒为 `0`；分层排序、短语加分、图增强与语义融合由 dsh 工具实现。MCP 版 `wiki_write` 返回 `{id, mode, bytes, version, created?, updated?}`：`version` 与 `wiki_read` 返回的 SHA-1 指纹一致，调用方可直接拿来做 `baseVersion` 续写，不必再读一次；`created`/`updated` 在笔记 frontmatter 包含它们时返回。`wiki_search` 与 `wiki_graph` 的 `title` 字段与 dsh 工具采用相同的回退规则：优先 `frontmatter.title`，其次是正文第一个 Markdown `# 标题`，最后是去掉扩展名的 id。分层 BM25/短语/图/语义排序只在 `@jacklika/dsh-tool-memory-filesystem` 中实现；MCP server 只依赖 `js-yaml` 与共享时间辅助包。`wiki_read` 与 dsh 工具一样返回 `mtime` + `modifiedExternally` 字段，`wiki_write` 同样归一化 `created`/`updated` frontmatter 时间戳（默认 Asia/Shanghai；`DSH_MEMORY_TIMEZONE` 可选择其他 IANA 时区）。`wiki_read`/`wiki_graph` 解析 `[[link]]` 目标与 dsh 工具使用相同的 Obsidian 语义：先精确仓库相对路径，再路径后缀，最后 basename 匹配，多重命中时优先路径段最少者、仍并列取码点序最小的 id。`memory_capture` 与 dsh 策展工具返回字段一致——`{written, id, mode, conflict, version, created?, updated?}`——但不含需要 memory-git 的 `committed`，也不含需要 agent 命名空间的 `scope`；由于没有审批通道，冲突时与 dsh 工具的无头行为一致地 fail closed（`written: false`、`conflict: true`，reason 指向 `conflictPolicy: 'skip'`），因此不带 `requireExisting` 而真正落盘的捕获总是整篇覆盖写；`requireExisting: true` 则表示声明的更新——默认以完整当前结论覆盖必须已存在笔记的正文（只有新增材料才显式传 `mode: 'append'` 以保留旧正文），笔记缺失时失败而非创建，且无需审批，`wiki_write` 也接受同一参数。笔记 id 拒绝反斜杠，失败信息只含仓库相对 id，不嵌入宿主路径。
- `memory_correct(id, baseVersion, summary, details?, tags?)` 与 dsh 纠错工具对齐：先读取精确 id，再仅在版本仍匹配时以完整当前正文覆盖。MCP 不返回 `committed`。`memory_capture` 会独立于宽泛搜索的截断，确认精确目标与全 Vault 的精确同标题命中；未指定明确 id 且多个笔记同标题时仍视为歧义。
- `memory_forget(id, baseVersion)` 将笔记移动到 `archive/<original-relative-path>`，并要求当前版本。封存后可以用新 ID 直接读取，普通搜索与图谱结果会排除这份笔记。
- Resources：通过 `resources/list` / `resources/read` 访问 `note:///<id>`。

## 能保证什么、不能保证什么

- 每个 MCP 进程串行处理自身请求；遵守协议的 MCP/dsh 写入还会使用同一个按笔记分区的 vault 锁。持锁超时不会修改笔记，MCP 不会自行回收废弃锁目录。
- 直接编辑文件的程序绕过锁。`baseVersion` 会拒绝受保护写入前可见的修改，但不能让未参与协调的外部编辑成为事务；原子 rename 防止内容写入一半。
- 不运行 `memory-git`；需要历史时在外部提交 vault，或走 dsh 路径。

## 客戶端驗證與疑難排解

| 驗證項目 | 預期結果 |
|---|---|
| 以支援範圍內的 Node.js 啟動程序 | 客戶端能初始化 stdio 連線。由客戶端啟動伺服器，stdin 與 stdout 用於通訊。 |
| 對伺服器腳本與 `--vault` 使用絕對路徑 | 即使客戶端工作目錄與終端不同，也能讀取預期的 Vault。寫入測試請使用獨立且可丟棄的 Vault。 |
| 列出工具和資源，再讀取一份已知筆記 | 可看到預期的工具，筆記資源使用 `note:///<id>`，回傳的筆記 ID 與設定目錄中的檔案一致。 |
| 以 `wiki_read` 回傳的版本更新筆記 | 版本檢查通過的寫入會回傳新版本。若衝突，先重讀並整合內容再重試。 |
| 寫入逾時 | 重試前先檢查目前的寫入器和筆記。MCP 不會自動回收已失效的鎖目錄。手動清除前請與 Vault 維護者確認。 |
| 需要提交或還原歷史時 | 使用含 memory-git 的 dsh Bundle，或另外管理 Git 歷史。MCP 伺服器只執行檔案系統操作。 |
