# 兼容性

## 已验证基线

| 组件 | 声明范围 | 已验证基线 |
|---|---|---|
| Node.js | `^22.19.0 || >=24.0.0` | 本地：22.23.2；CI 覆盖 Linux、macOS、Windows 上的 22.19.0 与当前 24.x |
| pnpm | 仓库开发使用 11.7.0 | 11.7.0 |
| DeepSeek Harness 包 | peer `>=0.1.7-rc.1 <0.3.0-0 || >=0.2.0-rc.1 <0.3.0-0 || >=0.2.2-rc.1 <0.3.0-0` | `0.1.7-rc.10`、`0.2.0-rc.1` 与 `0.2.2-rc.5` 均跑过完整套件；当前已验证线为 `0.2.2-rc.5`，两个 LLM provider 适配器也在该线上验证 |
| Cordis | peer `>=4.0.4 <4.2.0-0` | `0.2.0-rc.1` 线为 4.0.4；`0.2.2-rc.5` 线为 4.1.0（其工具包 peer `~4.1.0`） |
| Git | `git` 必须在 `PATH` 中；插件使用 `-C`、`init`、`rev-parse`、`status`、`add`、`commit` | 本地：Apple Git 2.50.1；CI 使用各 runner 自带 Git |

Harness peer 范围故意采用有界范围而非精确版本。Harness API 尚未稳定，桌面应用会自动更新，因此精确 peer 会把兼容但无关的新版本也变成加载时拒绝——这在验证本套件时已经发生过两次。有界范围保留了关键保护：下一个主版本线仍会在代码加载前被拒绝，因为上面的三个分支只接纳已验证的 0.1.x、0.2.0 与 0.2.2 线（从各自的 `-rc.1` 起），并明确排除 0.3.x 的每个预发布版本。在 Harness 运行时校验所用的 `includePrerelease` 语义下，第一个分支已覆盖两条已验证的预发布线；包管理器解析 peer 时使用默认语义，预发布版本只能命中在相同 major.minor.patch 上带预发布的比较符——因此每条已验证线各带一条同 tuple 分支。每当已验证线前进（例如到 `0.2.3-rc.x`）时，必须补一条对应 tuple 的分支；从未有过对应分支的线（例如 `0.2.1-rc.x`）能通过运行时校验，但无法被 npm/pnpm 解析。`-0` 后缀必不可少，因为 semver 开启 `includePrerelease` 时会把 `0.3.0-rc.1` 视为满足 `<0.3.0`。窗口内的每个发布都必须通过完整 CI 与独立的 Profile 安装测试，才能加入窗口；超出当前已验证线的扩容也需要同等证据。因此“允许”与“已验证”在当前指向同一窗口，当前已验证基线为 `0.2.2-rc.5`。

Harness 在 registry 安装前和 Profile 组合前都会检查所有 `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` peer。本套件的 Bundle 声明了该有界范围，因此超出验证线的运行时会先在加载前被拒绝。Harness 提供显式的 `allow-version --accept-risk` 豁免，但它是紧急用户决策，不是本套件的安装步骤。超出窗口的运行时通常应通过验证并移动窗口来解决。

## 引用的 Harness API

| 插件包 | 导入 |
|---|---|
| 所有 Cordis 插件 | `@deepseek-ai/cordis` 的 `Context`；`@deepseek-ai/schemastery` 的 config |
| scope | `@deepseek-ai/dsh-llm` 的 `ToolCallId`；`@deepseek-ai/dsh-tools` 的 `ToolDispatchExecution`、`ToolExecutionResult` 与 `ctx.tools.execute` |
| queue 与 git | `@deepseek-ai/dsh-tools` 的 `ToolExecutionResult` 与 `tools/execute` 瀑布 |
| filesystem、graph、vector、curator | `@deepseek-ai/dsh-tools` 的 `defineTool` / `ToolRunContext`；filesystem、graph、curator 也使用 `@deepseek-ai/dsh-util-values` 的 `JsonValue` |
| todo-anchor | `@deepseek-ai/dsh-tools` 的 `ToolExecutionResult` 与 `tools/execute` 瀑布；`@deepseek-ai/dsh-system-prompt` 的 `ctx.systemPrompt.context` |
| memory-anchor | `@deepseek-ai/dsh-system-prompt` 的 `ctx.systemPrompt.context`；`@deepseek-ai/dsh-llm` 的 `ToolCallId`；`@deepseek-ai/dsh-tools` 的 `ToolExecutionInput`、`ctx.tools.get` 与 `ctx.tools.execute`；`@jacklika/dsh-memory-time` 的 `formatBeijingTime`；Cordis 的 `session/event` 事件流（无 import —— 普通 `ctx.on`） |
| devin-bridge、llm-qoder | `@deepseek-ai/dsh-llm` 的 `LlmAdapter`、`LlmError`、`ToolCallId`、`ReasoningEffortId` 及注册接缝（`ctx.llm.registerAdapter`、`registerConfigurableProviders`、`registerModelDiscovery`）；`@deepseek-ai/dsh-attachment` 的 `attachments` 服务 |

`ctx.tools.execute` 在已验证窗口内有两种签名。0.1.7 与 0.2.0 线接受单次调用（`{ callId, name, arguments, signal, agent? }`），并以该调用的 `ToolExecutionResult` 兑现。0.2.2 线把它换成批量输入（`{ calls, signal, agent?, toolSet?, log? }`），以 `ToolBatchResult` 兑现，其 `results` 携带 `{ callId, result }`。需要发起嵌套调用的包（scope、curator、memory-anchor，以及 filesystem 的语义融合）通过 `setExecutor` 方法识别批量服务，并按对应形状派发，因此同一个构建可运行在两条线上。

0.2.2 线还要求在执行任何调用前挂载工具执行器：缺少执行器时 `ctx.tools.execute` 会以 `ToolExecutorUnavailableError` 拒绝。库包自身从不注册执行器；由部署挂载 `@deepseek-ai/dsh-tool-executor-native` 或 `-ptc`，包的测试组合也挂载 native 执行器，使 `test` 与 `bench:vault` 走真实派发路径。

Bundle 本身只包含 Cordis patch 与对成员包的运行时依赖。两个 provider 适配器是独立包：各自自带 `cordis.patch.yml`，直接挂载，从不经过 Bundle。

## 本套件依赖的 Harness 接缝

| 接缝 | 使用方 | 所依赖的契约 |
|---|---|---|
| 工具执行器选择 | 所有调用 `ctx.tools.execute` 的组合 | 0.2.2 通过 `ctx.tools.setExecutor` 为每个批次选择作用域执行器；最近的作用域优先，同一作用域内重复提供者会报错。缺少执行器是错误（`ToolExecutorUnavailableError`），没有回退，因此只挂载 `dsh-tools` 而不挂执行器的部署无法执行工具。 |
| `tools/execute` 瀑布 | scope、queue、git、todo-anchor；memory-anchor（作为调用方） | 监听器调用 `next()`，之后可读 `exec.name` / `exec.arguments`。todo-anchor 把错误结果视为“未写入”，绝不锚定它。memory-anchor 的自动入库会重新进入该流水线，并携带会话自己的 agent，因此 scope、queue、git 三层观察到的自动写入与模型发起的写入完全一致；插件发起的调用没有 `parent` token，在 `mode: 'ptc'` 下会折叠为 `UNKNOWN_TOOL`，此时 anchor 把该回合记为未写入，而不是告警。 |
| `ctx.systemPrompt.context` | todo-anchor | 注册有序的动态运行时上下文。`text` 可以是函数，在**每次提示词组装**时求值；结果长度为 0 则被丢弃。渲染出的快照被标注为取代此前的运行时上下文快照——这正是注入值能比压缩摘要活得更久的原因。 |
| `todo/write` 会话事件 | Harness，非本套件 | `todo_write` 把 `{content, status}[]` 作为会话事件持久化。本套件把它记录为**所依赖的事实**，而绝不作为自己调用的 API。 |
| `ctx.llm` 注册接缝 | devin-bridge、llm-qoder | 适配器把路由、可配置 provider 目录条目、以及以 settings 命名空间为键的模型发现作为三个独立句柄注册，各自随 fiber 释放。两个适配器都依赖目录条目提供选择界面渲染的显示名，也都不指望 `registerAdapter` 的 disposer 去关闭适配器自己持有的东西——子进程、HTTP 客户端与常驻 CLI 会话需要各自的 `ctx.effect` 释放路径。 |
| `attachments` 服务 | devin-bridge、llm-qoder | 图片引用经宿主 attachment store 解析为 provider 接受的字节。两个适配器都把该服务视为可选（devin 用 `ctx.get`，qoder 用 `ctx.inject`），因此在没有该服务的部署上，图片处理会退化为 Harness 展平的 handle 文本，而不是让整轮失败。 |
| `session/event` Cordis 事件 | memory-anchor | `ctx.sessions` 把每个会话事件（`turn/start`、`tool/call`、`tool/result`、`assistant/message`、`turn/end`）发布给后代上下文的监听器——与 `dsh-workspace-changes` 所订阅的是同一事件流。监听器只读观察：错误按监听器记日志，绝不向上传播。 |

## 本套件绕过的已知 Harness 缺口

- **没有 `todo_read`。** `todo_write` 全量替换清单，且没有任何工具把它读回来，因此停止写入的模型会一直看到自己上次的声明，而上下文里丢了清单的会话也无法找回。todo-anchor 把清单镜像进动态上下文，消除的是**丢失**那一半；**过期**那一半是行为问题，任何插件都无法消除。
- **`exec.agent` 的会话身份存在但类型单薄。** `tools/execute` 派发携带 `exec.agent.id`——即会话 id——todo-anchor 据此按会话分键清单。公开 `Agent` 类型只保证 `id`，因此插件做防御式读取（先 `id` 再 `sessionId`），并对无 scope 的组装回退到进程级最近清单。
- **任务清单状态不会被注入系统提示词。** `@deepseek-ai/dsh-system-prompt` 中没有任何 todo 贡献，因此被 resume、fork 或压缩过的会话没有一等公民途径找回当前清单。

一个 `todo_read` 工具，或每轮重新注入当前清单，都会让 todo-anchor 变得不必要。在它出现之前，镜像就是变通方案，而仓库笔记仍是持久记录。

## 跨平台说明

- Vault 路径通过 Node `path` 模块解析，并在任何读写前经过校验。
- Devin 适配器按平台解析凭据文件（Unix 上是 `~/.local/share/devin/credentials.toml`，Windows 上是 `%APPDATA%\devin\credentials.toml`，任意平台都可用 `DEVIN_CREDENTIALS_PATH`），并通过 `createRequire` 加载代理 agent，因此从不使用代理的部署不会加载任何代理依赖。
- 安装 `@jacklika/dsh-llm-qoder` 会一并安装 `@qoder-ai/qoder-agent-sdk`，后者的 `postinstall` 会从 `download.qoder.com` 下载约 56 MB 的 worker 运行时。默认拦截依赖构建脚本的 pnpm 版本会跳过这次下载，此后每一轮 qoder 调用都会在本地失败：`Qoder worker runtime not found` —— 因此安装它的 profile 必须放行该 SDK 的构建脚本，或把 `QODERCLI_PATH` 指向已有的 `qodercli`。详见该包 README 的运行时一节。
- 完整 Windows/macOS/Linux CI 矩阵会在每次 push 时运行 `install`、`typecheck`、`lint`、`test`、`build`、`test:multiprocess`、`test:pack` 与 `test:profile`。
