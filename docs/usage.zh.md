# 安装并使用记忆套件

可安装入口是 `@jacklika/dsh-memory`。仓库根目录是私有 pnpm workspace，不是 Bundle；不要把 GitHub 仓库根地址传给 `dsh plugin add`。

完整的工具与配置参考见 [reference.md](reference.md)。

## 从 registry 安装

套件已发布到 npm 的 `@jacklika` scope。把 Bundle 安装进已有或新 Profile：

```sh
dsh plugin --profile memory add @jacklika/dsh-memory@0.1.7-rc.44
```

Bundle 以运行时依赖带齐七个成员包，无需逐个安装。确保 `@deepseek-ai/dsh-base` 位于记忆 Bundle 之前，并加入 `@deepseek-ai/dsh-headless` 或 `@deepseek-ai/dsh-web-app` 等应用层。检查最终顺序：

```sh
dsh --profile memory --dump-config
```

预期记忆顺序是 `memory-scope`、`memory-queue`、`memory-git`、`tool-memory-filesystem`、`tool-memory-graph`，最后是默认禁用的 `tool-memory-vector`。

使用 Web 的 **Plugins** 页面或 `plugin_manager` 工具禁用、重新启用已安装 Bundle。Profile patch 会整项替换目标 row 的 `config`；请在覆盖项中写全本部署需要的配置。

通过官方包命令卸载：

```sh
dsh plugin --profile memory remove @jacklika/dsh-memory
```

卸载只移除包代码与 Bundle 选择，不会删除 `<workspace>/.plugins/memory/` 或显式配置的 Vault。

## 私人安装与本地安装

也支持直接从 checkout 安装，用于未发布改动或离线环境，不需要 registry 步骤：

```sh
pnpm install --frozen-lockfile
pnpm build
dsh plugin --profile memory add /absolute/path/to/jacklika-agent-plugins-repo/packages/memory
```

传入绝对路径，并指向 **Bundle** 包，绝不要指向仓库根。各平台只有写法不同：

| 平台 | 传入的路径 |
|---|---|
| macOS / Linux | `/home/me/src/jacklika-agent-plugins-repo/packages/memory` |
| Windows（PowerShell） | `C:\src\jacklika-agent-plugins-repo\packages\memory` |
| Windows（也接受正斜杠） | `C:/src/jacklika-agent-plugins-repo/packages/memory` |

路径含空格时请加引号。

必须先执行 `pnpm build`：`lib/` 被 gitignore，而 Bundle 的 `main` 与 `types` 入口就在其中。改动源码后重新执行 `pnpm build` 即可，Profile 本身无需重装。

Profile 会把该 Bundle 记录为 `link:` 依赖 —— Windows 上是目录 junction，POSIX 上是符号链接 —— 因此 checkout 必须留在你传入的位置。其余行为与从 registry 安装一致：

```sh
dsh --profile memory --dump-config
dsh plugin --profile memory remove @jacklika/dsh-memory
```

不要单独传入成员包（例如 `packages/tool-memory-filesystem`）。它不声明 `dsh.bundle`，`dsh plugin` 只会把它装成普通依赖，不会构成 Profile 层。

### 为什么只装 Bundle tarball 不够

`pnpm pack` 会把 Bundle 的 `workspace:*` 成员依赖改写成精确版本号。这些成员尚未发布，因此只装 tarball 会向 registry 请求它们，并以 `ERR_PNPM_FETCH_404` 失败；随后 `dsh plugin` 会还原 Profile 的 manifest 与 lockfile。要通过 tarball 分发，请使用私人 registry，或改用上面的 checkout 路径。

### 私人 registry

需要在多台机器安装时，把全部包发布到自己的 registry，并让 Plugin Manager 指向它。Harness 对不在其配置集合内的 registry 单独询问，因此私人 registry 不会回落到公共 registry。在 `plugin-manager` row 上设置 `registry`；认证沿用 pnpm 自身配置（`.npmrc`）：

```yaml
- id: plugin-manager
  config:
    registry: 'https://npm.example.internal/'
```

然后按[从 registry 安装](#从-registry-安装)中的方式按名称与版本安装。

## 打包 tarball 验证

仓库会构建并打包全部包、检查 tarball 内容，并在不引用源码 workspace 的独立目录里安装打包后的 Bundle：

```sh
pnpm install --frozen-lockfile
pnpm test:pack
pnpm test:profile
```

PowerShell 使用相同命令：

```powershell
pnpm install --frozen-lockfile
pnpm test:pack
pnpm test:profile
```

`pnpm pack:all` 默认把 tarball 写到 `artifacts/packages/`。`test:profile` 是可复现的本地安装路径：它用临时 pnpm overrides 把打包后的 Bundle 指向本地成员 tarball，运行真实 `dsh plugin` 命令，验证 `--dump-config`，卸载，并确认 Vault 保留。已发布的 Bundle 则从 registry 解析成员。

## 配置 Vault

Bundle patch 默认设置 `vaultRoot: '.plugins/memory'`，因此每次调用使用 `<session workspace>/.plugins/memory/`，除非被覆盖。相对 `vaultRoot` 以该工作区为基准；绝对路径选择共享 Vault。路径由 Node path API 处理，支持空格和非 ASCII 字符。若想改回每个插件的默认位置，需要覆盖所有会解析 `vaultRoot` 的行：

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
# tool-memory-vector 默认禁用；只在启用时才需要覆盖。
- id: tool-memory-vector
  config:
    vaultRoot: '.dsh/memory'
```

设置 `DSH_MEMORY_VAULT` 为绝对路径，可一次性覆盖 Bundle 默认的 `.plugins/memory`，适用于跨项目或共享 Vault，配置最短。`DSH_MEMORY_TIMEZONE` 指定生成时间戳的 IANA 时区（默认 `Asia/Shanghai`）。如果偏好逐行配置，请在每个会解析 `vaultRoot` 的插件上设置相同的绝对路径：`tool-memory-filesystem`、`tool-memory-graph`、`tool-memory-vector`（若启用）、`memory-queue` 和 `memory-git`。否则队列锁目录、图谱索引与 git 提交仍会留在按工作区隔离的默认位置，导致共享 Vault 不一致。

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
# tool-memory-vector 默认禁用；只在启用时才需要覆盖。
- id: tool-memory-vector
  config:
    vaultRoot: '/Users/user/Documents/memory-vault'
```

Bundle 默认 `.plugins/memory/` 会把知识库放在项目工作区内部，让它跟随项目。请在 Obsidian 中直接打开 `.plugins/memory/` 作为 vault 根目录（而不是打开整个项目根目录，因为 Obsidian 会把 `.plugins/` 这类点开头的目录从文件浏览器和图谱中隐藏掉）。首次写入时会自动创建该目录；仓库的 `.gitignore` 已经把 `.plugins/` 忽略。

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
# tool-memory-vector 默认禁用；只在启用时才需要覆盖。
- id: tool-memory-vector
  config:
    vaultRoot: '.plugins/memory'
```

如果你之前安装过 `0.1.7-rc.5` 或更早的 Bundle，默认知识库位置是 `<workspace>/.dsh/memory/`。升级后，可以把旧笔记迁移到 `.plugins/memory/`（例如 `mv .dsh/memory .plugins/memory`），或者在 Profile patch 中把每个 `vaultRoot` 都改回 `.dsh/memory/`。

## Memory curator 工作流

Bundle 包含 `memory-curator`，提供四个高层工具；`memory_forget` 注册在 `tool-memory-filesystem`，这里一并列出。它们会自动注册到工具表，但除非挂载 `memory-vault` skill（见[单独挂载 Skill](#单独挂载-skill)），模型不会主动在任务前后调用它们。

- `memory_recall(query)` — 在开发任务开始时调用。搜索知识库中的相关笔记，让 agent 基于已有上下文继续工作，而不是重复提问。其 `total` 始终报告全库命中数，即使返回的命中列表被截断；任一层截断（搜索层上限或 recall 自身的 20 条展示上限）都会令 `truncated` 为 `true`，模型据此知道何时该收窄查询。`memory-anchor` 写入的逐回合自动入库笔记会从命中列表中隐藏，并从 `total` 中扣除，记账内容不会挤占策展知识。
- `memory_capture(title, summary, ...)` — 在有意义的任务结束时调用。它根据标题生成稳定笔记 id，检查是否与现有笔记冲突；若发现冲突，会请求用户审批，通过后再把知识写入共享策展区。传入 `requireExisting: true` 表示严格更新由标题推导或显式指定的目标 `id`（不会重定向到同标题的其他笔记，目标必须已存在）：默认以完整的当前结论覆盖旧正文、不请求审批，笔记缺失时失败而不是静默新建。只有新增材料才显式传 `mode: 'append'`，此时旧正文仍可见。捕获会直接检查目标是否存在，并独立于宽泛关键词搜索的结果上限检查全 Vault 精确同标题命中；未指定明确 id 且多个笔记同标题时拒绝猜选。
- `memory_correct(id, baseVersion, summary, details?, tags?)` — 纠错前先对精确目标调用 `wiki_read`，再传入返回的 `id`、作为 `baseVersion` 的 `version` 和完整新结论。笔记缺失或版本变化时拒绝写入；旧正文被替换，未指定的元数据保留。不追加，也不根据标题猜选目标。
- `memory_forget(id, baseVersion)` — 由 `tool-memory-filesystem` 注册：把一条策展笔记归档到 `archive/<原 id>`；`memory-git` 提交这次移动，原 id 仍可读取，搜索与图谱默认排除它。版本过期时失败关闭。
- `memory_compact(scope?, maxAgeDays?, keepSessions?, dryRun?)` — 维护 pass。`scope: 'auto-capture'` 归档超过 `keepSessions` 的旧逐回合捕获；`scope: 'stale'` 归档早于 `maxAgeDays` 且无入链 `[[links]]` 的笔记。该 pass 只读取显式链接边，稠密关键词图不会撑大它。`dryRun: true` 预览选中项。

`memory_capture` 还接受 `supersedes: [ids]`：新笔记提交后，列出的每篇笔记由 `memory_forget` 归档，新笔记在 frontmatter 记录这些 id——这是把多篇报告合并为一篇规范笔记的受支持方式。`memory_capture` 默认 `scope: shared`，笔记落在 `shared/notes/` 下，由 `memory-git` 自动提交。若使用 `scope: private`，笔记会进入当前 agent 命名空间（`agents/<key>/`），不被其他 session 共享。

要让规模变大的 `shared/notes/` 保持可浏览，可配置 curator 的 `categories`（`<分类>` → `<选择标签>`）：捕获的标签命中第一个分类时，笔记落在 `shared/notes/<category>/<slug>.md`；未命中的捕获保持平铺，因此启用分类不会移动既有笔记。单次调用可显式传 `category`。只读的 `wiki_index` 工具按目录与标签列出 Vault 分组；在 filesystem 行设置 `advancedTools: true` 后启用（profile 的行 patch 会替换整行配置，因此需重复该行的其他键）：

```yaml
- id: memory-curator
  config:
    categories:
      acceptance: [acceptance, rc31]
      audit: [audit, security]
      design: [design, rfc]
```

当发现冲突但部署环境没有 approval 服务（如 CI）时，`memory_capture` 默认失败关闭，不会静默覆盖。可以在插件配置或单次调用中设置 `conflictPolicy: skip`，让它在冲突时静默跳过。

使用 `agentKey` 获得跨 session 稳定的私有命名空间：

```yaml
- id: memory-scope
  config:
    agentKey: 'main'
```

`agentKey` 为空时写入 `agents/<session id>/`；配置后写入 `agents/<agentKey>/`。不是安全路径段的 session id 会映射到带哈希的 `~<readable>-<hash>` 命名空间，避免不同拼写碰撞。以 `shared/` 开头的路径不重写，并默认由 `memory-git` 提交。

注意 `memory-scope` 只提供**路径命名空间隔离**——防止不同 agent 意外写入同一个笔记 id。它**不**控制 git 提交范围。默认情况下，`memory-git` 同时提交 `shared/` 和 `agents/` 下的写入（`prefixes` 默认值为 `['shared/', 'agents/']`），因此私有命名空间的笔记仍然会出现在共享 Vault 的 git 历史中。若要把 agent 作用域的笔记排除在 git 之外，可以覆盖 git 插件的 `prefixes`，只提交 shared 笔记：

```yaml
- id: memory-git
  config:
    prefixes: ['shared/']
```

`memory-git.nestedRepo` 默认 `init`：创建 Vault 自己的仓库，绝不加入父仓库。`inherit` 选择最近的父仓库；`own` 要求 `<vault>/.git` 已存在。插件永不修改全局 Git 配置，也永不 push。

## 单独挂载 Skill

安装工具不等于安装 agent 指导。通过现有 `skill-filesystem` row 挂载 `skills/memory-vault`。

POSIX 路径：

```yaml
- id: skill-filesystem
  config:
    customSkillDirs: ['/home/me/src/jacklika-agent-plugins-repo/skills']
```

Windows YAML 路径（正斜杠可避免反斜杠转义）：

```yaml
- id: skill-filesystem
  config:
    customSkillDirs: ['C:/src/jacklika-agent-plugins-repo/skills']
```

目录无效时由 `skill-filesystem` 给出诊断，不影响记忆工具的安装。

## Vector 搜索

Bundle 默认禁用 vector。只有显式提供 HTTP(S) endpoint 与 model 后再启用：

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

把 key 放在该环境变量中。它只作为 endpoint 的 Bearer token 发送，不会写进 Vault、Git 或错误消息。

## 手动可用性冒烟测试

自动化闸门覆盖了正确性、并发、打包与 Profile 装配；只有真实会话才能证明模型真的用得上这条链。安装 Bundle 并重启后，在桌面应用里跑一遍。

`desktop` Profile 归 Electron 应用独占 —— CLI 会拒绝 boot、`--dump-config` 或插件管理 —— 所以请通过 Web 的 **Plugins** 页面添加 Bundle，而不是用 `dsh plugin`。

| 让 agent 做 | 然后核对 |
|---|---|
| 写一条 `shared/notes/x.md` | `<workspace>/.plugins/memory/shared/notes/x.md` 存在，且 `git -C <vault> log --oneline` 有一条作者为 `dsh-memory-git` 的 `wiki_write` 提交 |
| 写一条私有笔记 `daily/x.md` | 落到 `<vault>/agents/<session id>/daily/x.md`；`memory-git` 默认提交 `agents/`，如需排除请设 `prefixes: ['shared/']` |
| 读取笔记并跟随 `[[链接]]` | `wiki_read` 在 `linkedNotes` 中返回被链接的笔记 |
| 搜索 vault / 展示链接图 | `wiki_search` 返回被上限截断的命中列表外加 `total` 与 `truncated`；`wiki_graph` 返回节点与边，节点/边上限分别由 `truncated`/`edgesTruncated` 标记，`includeKeyword: false` 只返回显式 `[[link]]` 边 |
| 查看 vault 的组织方式 | 在 filesystem 行开启 `advancedTools`，再用 `wiki_index` 按目录与 frontmatter 标签列出 id 与标题，受 `maxIndexNotes` 限制并通过 `truncated` 报告截断 |

`<vault>` 默认为 `<session workspace>/.plugins/memory/`。请单独挂载 `skills/memory-vault`（`customSkillDirs`），否则模型不会知道"先读后写"与 `baseVersion` 的约定。

## 可观测性

记忆套件通过 Cordis 日志器（`ctx.logger`）输出结构化运行时诊断信息，前提是部署环境启用了对应日志级别。套件本身不收集指标、链路或遥测数据；可观测性由本地日志与内置审计轨迹组成。

- `debug` —— 由 `memory-queue`（锁获取/释放、stale 锁回收或拒绝、超时）、`memory-git`（git 命令调用与 `index.lock` 重试）、`memory-scope`（id 拒绝、命名空间重写、透传）和 `memory-curator`（召回过滤计数与捕获目标/冲突决策）输出。
- `warn` —— 在注册失败（任意插件）、`memory-queue` 锁超时、`memory-git` git/命令失败、`memory-anchor` 自动捕获失败，以及 `tool-memory-filesystem`/`tool-memory-graph` 跳过不可读仓库条目时输出。
- 审计轨迹 —— `memory-git` 将每个匹配的 `wiki_write` 提交到 `<vault>/.git`，提交主题为笔记 id；`memory-anchor` 将每轮会话写入 `shared/notes/auto-capture/` 下的 `auto-capture` 笔记。这两者共同构成“何时改了什么”的持久时间线。

在 Profile 中将 DSH/Cordis 日志级别设为 `debug` 即可启用运行时日志。套件有意不记录笔记正文内容，仅记录 id、计数、版本指纹和错误消息。

## 常见问题

| 现象 | 处理 |
|---|---|
| Bundle 无法识别 | 安装 `@jacklika/dsh-memory`，不要安装仓库根；检查打包后的 `package.json` 含 `dsh.bundle.patch`。 |
| 成员包装上了但不构成 Profile 层 | 应传 `packages/memory`，而不是 `packages/tool-memory-filesystem`；不含 `dsh.bundle` 的包只会成为普通依赖。 |
| Bundle 无法解析某个成员包 | 安装成员均已发布的 Bundle 版本，或改用 checkout 路径安装（见[私人安装与本地安装](#私人安装与本地安装)）。 |
| 缺少 `lib/index.js` | 运行 `pnpm build`；发布前运行 `pnpm test:pack`。 |
| peer 版本不兼容 | 使用 [compatibility.zh.md](compatibility.zh.md) 中声明的有界 Harness 版本范围内的版本；不要压制 peer 检查。 |
| Git 不存在 | 安装 Git 并确认 `git --version` 可在 `PATH` 运行，或在自定义 Bundle 中不挂 `memory-git`。 |
| Git identity 错误 | 插件通过 `git -c` 提供单次命令 identity，永不改全局配置；查看原样返回的 Git 错误。 |
| Vault 无权限 | 选择可写的 `vaultRoot`；工具会返回结构化的仓库相对错误（如 `cannot read note "x.md": permission denied`），扫描则跳过不可读条目并记 `warn` 日志，而不是整次失败。 |
| 锁超时 | 检查其他活跃 writer；同机 stale lock 只有在心跳持续不变且 PID 确实已死亡后才回收；其他主机的 owner 默认等到 timeout，除非启用 `reclaimForeignLocks`，或运维确认该主机已停并清理锁。 |
| Skill 未加载 | 检查 `customSkillDirs` 指向包含 `memory-vault/SKILL.md` 的目录；非 HMR Profile 需重启。 |
| Vector endpoint 错误 | 检查 HTTP(S) URL、model、环境变量 key、timeout 与 OpenAI 兼容的 `data[].embedding` 响应。 |

## 升級與復原檢查清單

1. 升級前記錄使用中的 Profile、Bundle 版本和 Vault 根目錄。等寫入器閒置後備份 Markdown、附件和 Vault 自身的 Git 歷史。將備份放在使用中的 Vault 外，避免它出現在搜尋結果。
2. 將已安裝的 Harness、Cordis 版本與[已驗證的相容範圍](compatibility.zh.md)比對。需要可重現部署時固定 Bundle 版本。Harness 0.2.2 的 Profile 除了基礎層與應用層，還需要工具執行器。
3. 以獨立的 Profile 和 Vault 副本測試升級。執行[手動驗收](#手动可用性冒烟测试)。新增筆記前，先用 `memory_runtime_info` 確認實際使用的 Vault。
4. 在隔離 Vault 驗證索引、私人與共用路徑，以及 `wiki_write` 回傳的寫入後版本。若啟用 Git，也驗證 `wiki_history`。寫入與提交是兩個結果；若提交失敗，先檢查回傳結果和 Git 狀態再重試。
5. 遇到版本衝突時重新讀取確切筆記，將變更和最新內文整合，再以新的 `baseVersion` 重試。要取回較早的提交內容，先查歷史，再透過寫入佇列使用 `wiki_restore`。直接編輯檔案會繞過佇列，應視為外部寫入。
6. 升級失敗時先停止受影響的寫入器，還原先前 Profile 與 Bundle 版本並核對 Vault 根目錄。只有需要時才從備份復原資料，且要先保留備份後新增的變更。恢復正常寫入前，再跑一次驗收。
