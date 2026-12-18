# we-assistant

双微信 OpenClaw 插件。线上兼容 ID 为 `weixin-reminders`，保留原插件目录、工具名及 `~/.openclaw/weixin-reminders.sqlite`。使用 Node 24 LTS，OpenClaw 2026.12.12，腾讯微信插件 2.4.10。

`deploy/openclaw.example.json` 是最小脱敏示例，不可覆盖生产配置。独立扫码后，按实际账号配置两个不同的 accountId 和 to，确保 `bindings` 与 `cron.agents` 一一对应。生产环境密钥仅放在 `/etc/openclaw/gateway.env` 的 `OPENCLAW_RELAY_KEY`，文件由 root 持有，权限 0600。保持管理端口仅监听回环地址。

首次部署复制 `deploy/settings.example.json` 为插件旁的 `settings.local.json`，按实际情况填写。`names-tt.md` 与 `names-partner.md` 是各自工作区的个人说明，和 `settings.local.json` 一样不入库。公共规则加对应的个人说明组成各自的 `AGENTS.md`，`SOUL.md` 为共用回复风格。发布时只更新受管文件，保留聊天、凭证和运行时数据库。禁止用整个目录覆盖 `.openclaw`。

## V2 运行方式

- `npm run check` 检查语法和工具声明；`npm run build` 从白名单生成 `dist/`，无需第三方依赖。干净 checkout 不包含真实昵称；本地启动前先复制示例。不要把私有配置放进 `dist/` 或 Git。
- `core.mjs` 固定绑定身份，`relay.mjs` 负责即时传话，`reminders.mjs` 保留原调度、数据和状态。每次只在两人的微信私聊提供工具，未绑定助手不开放。
- `search.mjs` 使用现有 relay 的 HTTPS Responses 接口和 `OPENCLAW_RELAY_KEY`。仅模型选择调用时，单独用已验证的 `gpt-6.3-astra` 查询公开信息，不发送历史；可能额外消耗中转额度。未完成真实检索或无来源时失败。不要开放通用浏览器或 shell 权限。
- `memory.mjs` 在原 SQLite 内首次访问时新增 `memories` 表和索引，不导入历史。按绑定身份散列隔离 private、双方共享 shared、双方可读但本人可写 preference。两人绑定变化会改变共享命名空间，重新绑定前备份并核对身份，不自动迁移旧数据。状态变更不保留历史；删除记忆不会删除已有对话和数据库备份。权限隔离不防服务器管理员。模型负责按规则分类，非每句话都能保证自动记住；重要项请显式要求保存并查询确认。

## 发布和回滚

用独立发布锁串行发布。只修改 `deploy/openclaw.example.json` 对应的工具白名单和动作权限；不要用示例替换线上账号、模型或绑定。先运行 `openclaw config validate`，在没有即将触发任务的时间段备份线上插件、工作区规则、配置及数据库（SQLite backup API）。

部署 `dist/` 中的模块、包清单和插件清单，合并目标端 `settings.local.json`，放入 `/opt/weixin-reminders/`。依次拼接 `reminder-guidance.md`、`assistant-guidance.md`、对应的私有 `names-<agent>.md` 生成各自工作区的 `AGENTS.md`。检查旧规则有无人工修改。用 `systemctl restart openclaw-gateway` 后等待 `/readyz`，核对 `openclaw channels status --json` 两个账号及 `weixin-reminders: scheduler ready`。失败时恢复插件、配置和规则，重启服务；不覆盖有新数据的数据库。旧版不读取新增表，回滚无需删表。
