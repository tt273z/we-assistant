# we-assistant

双微信 OpenClaw 插件。线上兼容 ID 为 `weixin-reminders`，保留原插件目录、工具名及 `~/.openclaw/weixin-reminders.sqlite`。使用 Node 24 LTS，OpenClaw 2026.12.12，腾讯微信插件 2.4.10。

`deploy/openclaw.example.json` 是最小脱敏示例，不可覆盖生产配置。独立扫码后，按实际账号配置两个不同的 accountId 和 to，确保 `bindings` 与 `cron.agents` 一一对应。生产环境密钥仅放在 `/etc/openclaw/gateway.env` 的 `OPENCLAW_RELAY_KEY`，文件由 root 持有，权限 0600。保持管理端口仅监听回环地址。

首次部署复制 `deploy/settings.example.json` 为插件旁的 `settings.local.json`，按实际情况填写。`names-tt.md` 与 `names-partner.md` 是各自工作区的个人说明，和 `settings.local.json` 一样不入库。公共规则加对应的个人说明组成各自的 `AGENTS.md`，`SOUL.md` 为共用回复风格。发布时只更新受管文件，保留聊天、凭证和运行时数据库。禁止用整个目录覆盖 `.openclaw`。
