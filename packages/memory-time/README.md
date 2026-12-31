# @jacklika/dsh-memory-time

Shared timestamp formatting for the `dsh-memory` suite.

`formatBeijingTime(date)` returns an ISO-like string with an explicit UTC
offset. The default zone is Asia/Shanghai (`+08:00`), used by note frontmatter,
append-section headings, MCP reads, and auto-capture sections so the audit log
stays on one clock. Set `DSH_MEMORY_TIMEZONE` to any IANA zone (for example
`America/New_York` or `UTC`) to use a different local clock; daylight-saving
transitions are followed for that instant. An invalid value fails on the next
timestamp format with a clear error instead of silently falling back.

```sh
DSH_MEMORY_TIMEZONE=America/New_York dsh --profile memory
```
