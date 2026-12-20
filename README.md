# we-assistant

两个独立微信助手共用一个 OpenClaw Gateway。支持个人和共同提醒、原文传话、按需联网查证、私人记忆及共同清单。保留兼容 ID `weixin-reminders`、工具名和原数据库路径。

## 本地开发

使用 Node.js 24 LTS（至少 24.16，CI 使用 24.24.0）。没有外部 npm 依赖。生产基线为 OpenClaw 2026.12.12 和腾讯微信插件 2.4.10。

```sh
npm run check
npm test
npm run build
COPYFILE_DISABLE=1 tar -czf local.tar.gz -C dist .
npm run verify -- local.tar.gz
```

测试和产物验证使用示例账号、临时 SQLite 及模拟微信，不依赖本机的私人配置。实际加载插件前，将 `config.example.json` 复制为插件根目录的 `settings.local.json`，按需修改；也可以设置 `WE_ASSISTANT_SETTINGS` 指向私有文件。`.env.example` 是部署参考，不会被自动加载。

| 路径 | 职责 |
| --- | --- |
| `index.mjs` | OpenClaw 插件入口，保留 identify、manage、deliver 导出 |
| `src/core/` | 配置、绑定身份、数据库、权限和微信投递 |
| `src/modules/` | reminder、relay、memory、search 四个业务模块 |
| `prompts/` | 公共风格、提醒、传话、记忆及联网规则 |
| `migrations/` | 依次迁移旧提醒表、跨账号来源和记忆表 |
| `tests/` | Node 原生回归测试 |
| `deploy/` | 示例配置、systemd、发布文件白名单及解包验证 |
| `scripts/` | 构建、服务端发布、健康检查与回滚 |

## 隐私和运行配置

- `deploy/openclaw.example.json` 只展示最小配置，不能覆盖线上配置。分别扫码后，按两个不同的微信 accountId 和 to 设置 `bindings` 与 `cron.agents`。`session.dmScope` 保持 `per-account-channel-peer`。未绑定的默认助手不开放业务工具。
- 用户名称、私人说明、数据库、API Key 和微信凭证均不入库。`OPENCLAW_RELAY_KEY` 通过 `/etc/openclaw/gateway.env` 传入（root，0600）。网关只监听回环地址。搜索工具按需向已配置的 HTTPS Responses 中转发送查询，使用 `gpt-6.3-astra` 的托管搜索；无有效引用或未实际检索时返回失败。搜索可能另行计费。
- 状态目录默认 `~/.openclaw`，可用 `OPENCLAW_STATE_DIR` 指定。`weixin-reminders.sqlite` 放在发布目录之外。首次打开时在事务中记录 `we_assistant_migrations`，识别旧表已有的 sender 列。新迁移按三位前缀递增，加入 `deploy/files.txt`，不可重写既有迁移。只自动应用向后兼容的变更。
- `private` 仅本人可读写；`shared` 双方可读写；`preference` 本人写、双方读。重绑会改变记忆命名空间，迁移前先核实身份。模型按规则判断何时存取，不能保证每句话都被记住。删除记忆不删除旧会话和备份。该隔离不限制服务器管理员。

## 微信回复延迟

插件和网关配置分开发布。插件将 `we_search` 的一次请求（含读取正文）限制在 35 秒内，输出上限为 900 tokens。网关提供 `runId` 时，同一用户同一轮最多发起一次搜索，包括并行调用和超时后的重试。防重记录只在进程内保留一小时，不保存查询词。没有 `runId` 的独立工具调用只受单次超时限制。35 秒不包括主模型判断、生成回答和微信投递。

已有网关使用 `deploy/openclaw.latency.patch.json` 增量合并，只调整微信私聊历史窗口，不修改思考等级。以网关用户在相同环境下先记录原有窗口设置，确认预检通过后再执行第二条命令。Jenkins 插件包不会应用此补丁。

```sh
openclaw config patch --file deploy/openclaw.latency.patch.json --dry-run --json
openclaw config patch --file deploy/openclaw.latency.patch.json
```

- `channels.openclaw-weixin.dmHistoryLimit: 8`：OpenClaw 2026.12.12 内嵌运行时按批次保留最近 8–12 轮。仅限制发送给模型的历史，不删除会话或 SQLite 记忆，不额外调用模型生成摘要。更早的未保存细节可能需要用户补充。
- 上线后分别核对两个账号的普通聊天、连续追问、记忆权限、提醒和查证，比较微信消息创建至发送成功的时间、输入 tokens 和每轮搜索次数。
- 回滚时恢复原有窗口设置。若原来未设置，使用 `openclaw config unset channels.openclaw-weixin.dmHistoryLimit`。插件回滚不会撤销网关配置。

## GitHub 和 Jenkins

从 `master` 切 `feature/*`、`fix/*`、`refactor/*` 或 `hotfix/*`，推送后在分支任务中手动构建。`master` 的 push 事件通过 Webhook 触发构建，历史 `develop` 分支不参与。分支根目录必须有 `Jenkinsfile`。

Jenkins 使用 **Multibranch Pipeline → GitHub**，只发现可信仓库的上述分支，不发现 fork 和 PR。自动构建分支正则为 `^master$`，抑制索引触发、保留 Webhook，关闭定时扫描。使用 Apple Silicon Homebrew 的 Node 24。CI 不绑定生产密钥，不执行生产发布脚本。

`Checkout → Test → Build → Deploy → Health Check` 使用同一份归档。`Build` 用临时数据库和模拟微信验证包内功能，再归档压缩包和 SHA-256。后两步释放构建节点，调用受保护的 `/production/stage-artifact`，由它通过 Copy Artifact 获取本次上游构建的文件，校验分支、触发来源、提交和摘要。生产密钥只绑定到该任务；分支代码必须可信，文件夹凭据不能隔离同一操作系统账号下的进程。

- **正式发布**：`master` 的 Webhook 或所有者在可信分支点击 **Build Now**。`release` 上传并激活，VPS 在发布锁内完成备份、切换、就绪检查及失败回滚。`live` 复核当前插件的版本摘要、服务状态和 `/readyz`。这一步若因断网失败，应先查看服务端实际状态，不能据此推断已回滚。
- **只做预检**：Replay 使用 `preflight` 和 `health`。前者上传并走相同的校验和规则生成，不停服；后者检查候选包摘要和现役服务，不代表新版本已上线。生产任务必须拒绝 Replay、分支扫描、其他仓库和无上游请求的激活。
- 任意 `master` push 都可能触发发布，若只允许 PR 合并，请在 GitHub 保护主分支。功能分支手动发布会使线上版本暂时不同于 `master`。

## 正式切换（Linux，受信任的服务端安装）

1. 管理员预装审核过的 `scripts/*.sh` 和同级 `deploy/files.txt` 至受保护目录，如 `/usr/local/lib/we-assistant/{scripts,deploy}`。准备已有插件目录 `/opt/weixin-reminders/` 与其中的私有 `settings.local.json`。将每位用户的昵称说明（不含公共规则）存放到 `/etc/openclaw/we-assistant/names-tt.md` 和 `names-partner.md`。首次接管前核对两个工作区 `AGENTS.md` 和 `SOUL.md` 的人工修改，脚本会根据模板和私有说明重新生成这两个文件。
2. `bash scripts/deploy.sh --validate SHA256` 校验固定候选文件 `/var/lib/jenkins-deploy/we-assistant.tar.gz` 并比对两套规则。`--prepare` 额外建立备份。`--activate` 重新校验、检查提醒、备份并切换服务。仅允许受限接收器调用服务器预装的固定入口，禁止给分支任务管理员密钥、任意命令或自由指定上传路径。运维脚本不打入插件包，脚本变更需管理员单独安装。
3. 脚本串行发布，仅接收白名单中的普通文件。若已有提醒正在发送或四分钟内即将触发则停止。`/var/backups/we-assistant` 保存旧代码、两套规则和数据库一致性快照，含隐私数据，需限制权限并管理保留期。服务停止期间切换插件，检查 `/readyz`、本次启动的调度器及两个微信连接。
4. 激活失败时自动恢复旧代码与规则。用 `bash scripts/rollback.sh --check VERSION` 检查快照能否展开，不重启服务；人工恢复才执行 `bash scripts/rollback.sh --restore VERSION`。`VERSION` 使用实际激活日志中的 `Previous version`。不自动恢复数据库或配置，以免丢失发布后的新数据。若迁移不兼容，需要另行审核数据库恢复方案。不要覆盖 `.openclaw` 或将个人配置打入 `dist/`。
