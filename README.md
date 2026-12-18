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

## GitHub 和 Jenkins

从 `master` 切 `feature/*`、`fix/*`、`refactor/*` 或 `hotfix/*`，推送后在自己的分支跑检查、测试、构建和归档，再通过 PR 合并回 `master`。历史 `develop` 分支不参与。产物名中的 `/` 转为 `-`，带提交 SHA 和单独的 SHA-256 文件。

Jenkins 使用 **Multibranch Pipeline → Git**，只配置可信仓库的 HTTPS 地址，分支过滤为 `master feature/* fix/* refactor/* hotfix/*`，不发现 fork 和 PR。流水线从仓库读取 `Jenkinsfile`，使用 Apple Silicon Homebrew 的 Node 24。公共仓库拉取无需凭证。只扫描受信任引用，不能依赖 Jenkinsfile 内的校验防止恶意脚本。CI 不绑定生产密钥，也不会发布。生产发布应放在独立、受保护的任务中，仅接收人工确认过的 `master` 构建，不执行来自功能分支的部署脚本。

## 服务端发布（Linux，独立于 CI）

1. 管理员预装审核过的 `scripts/*.sh` 和同级 `deploy/files.txt` 至受保护目录，如 `/usr/local/lib/we-assistant/{scripts,deploy}`。准备已有插件目录 `/opt/weixin-reminders/` 与其中的私有 `settings.local.json`。将每位用户的昵称说明（不含公共规则）存放到 `/etc/openclaw/we-assistant/names-tt.md` 和 `names-partner.md`。首次接管前核对两个工作区 `AGENTS.md` 和 `SOUL.md` 的人工修改，脚本会根据模板和私有说明重新生成这两个文件。
2. 仅上传审核过的 `we-assistant-master-<12位提交>.tar.gz`。由受信任的服务器端管理员以绝对路径和独立核对的 SHA-256 执行 `bash scripts/deploy.sh /path/to/archive SHA256`。文件名与校验值不能替代真实的分支授权。脚本不应被授予任意路径的免密 sudo。
3. 脚本串行发布，仅接收白名单中的普通文件。若已有提醒正在发送或四分钟内即将触发则停止。`/var/backups/we-assistant` 保存旧代码、两套规则和数据库一致性快照，含隐私数据，需限制权限并管理保留期。服务停止期间切换插件，检查 `/readyz`、本次启动的调度器及两个微信连接。
4. 激活失败时自动恢复旧代码与规则。人工回滚执行 `bash scripts/rollback.sh <发布日志中的 Previous version>`。不自动恢复数据库或配置，以免丢失发布后的新数据。若迁移不兼容，需要另行审核数据库恢复方案。不要覆盖 `.openclaw` 或将个人配置打入 `dist/`。
