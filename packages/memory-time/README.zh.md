# @jacklika/dsh-memory-time

dsh-memory 套件的共享时间戳格式化工具。

`formatBeijingTime(date)` 返回带显式 UTC 偏移的类 ISO 字符串。默认时区是 Asia/Shanghai（`+08:00`）；笔记 frontmatter、append 小节标题、MCP 读取与自动捕获小节都使用同一时钟，避免审计日志混用不同时区。把 `DSH_MEMORY_TIMEZONE` 设为任意 IANA 时区（例如 `America/New_York` 或 `UTC`）即可使用另一套本地时钟；格式化会按该时刻的夏令时状态计算偏移。非法值会在下一次格式化时间戳时明确报错，不会静默回退默认时区。

```sh
DSH_MEMORY_TIMEZONE=America/New_York dsh --profile memory
```
