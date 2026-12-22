# we-assistant 3

运行在 Node.js 24 上的双人微信文字助手。一个独立服务完成扫码绑定、按账号轮询、GPT Responses 调用、工具执行和提醒调度，无需 OpenClaw、npm 依赖或外部数据库。仅处理已绑定用户的普通私聊文字，不处理群消息、引用、图片、语音和文件。

## 使用和开发

使用 Node.js 24.16+（CI 使用 24.24.0）或 26.1+。发布脚本测试需要 Python 3.10+。初次扫码、配置、性能测试及离线数据交接见 [V3 运行说明](v3/README.md)。

```sh
npm run check
npm test
python3 -B tests/release_test.py
npm run build
COPYFILE_DISABLE=1 tar -czf we-assistant-local.tar.gz -C dist .
npm run verify -- we-assistant-local.tar.gz
```

测试使用临时 SQLite、模拟微信和模拟模型。`npm run bench` 在回环端口模拟双账号消息；不计外网、模型推理和长时间常驻开销。

| 路径 | 说明 |
| --- | --- |
| `v3/main.mjs`、`v3/service.mjs` | 入口、健康检查、独立账号轮询、定时任务及优雅停机 |
| `v3/runtime.mjs`、`v3/transport.mjs`、`v3/typing.mjs` | 消息验证、收件游标、回复防重、上下文及输入提示 |
| `v3/assistant.mjs`、`v3/receipts.mjs` | 模型与工具循环、工具参数验证、确定性指令和回执 |
| `src/core/`、`src/modules/` | 身份和权限、数据迁移、记忆、提醒、传话及查证 |
| `prompts/` | 回复风格和业务规则；账号的私人称呼说明不入库 |
| `scripts/handoff.mjs` | 一次性离线交接；日常发布不运行它 |

## 状态与隐私

- `WE_V3_DIR` 目录 0700，私有文件 0600。生产使用 `/var/lib/we-assistant-v3`。`WE_RELAY_KEY` 由系统服务从 `/etc/we-assistant-v3/relay.env` 注入，禁止将 `.env`、真实绑定、令牌、个人说明、数据库或备份提交到仓库。
- `sessions.sqlite` 按账号及对方标识隔离，记录收件位置、会话令牌、已处理消息和最近四轮成功对话。不要让多个实例轮询同一绑定。状态不明的投递不可盲目重发。
- `weixin-reminders.sqlite` 保留原表、迁移序号和身份哈希。私人记忆仅本人可见，共同清单双方可编辑，生活偏好双方可见但只有本人能改。重绑会改变归属，不能随意替换 `agent`、`accountId`、`peer`。删除条目不会清除旧备份。
- 模型默认 `gpt-6.3-astra`、`medium`。主对话和查证使用配置的 HTTPS Responses 中转，可能产生费用。联网查证仅传公开查询词，单轮最多一次，35 秒超时，无有效来源不返回成功。权限由服务校验，模型不指定实际账号或凭证。

## Jenkins 发布

从 `master` 创建 `feature/*`、`fix/*`、`refactor/*` 或 `hotfix/*`，经 PR 合并。Jenkins Multibranch 的 `master` Webhook 运行 `Checkout → Test → Build V3 → Deploy → Health Check`。分支 Build Now 仅限可信所有者，可能直接激活生产；Replay 仅做 `preflight` 和 `health`。不要对不可信分支开放构建权限。

唯一产物 `we-assistant-<branch>-<short-sha>.tar.gz` 与 `.sha256` 使用同一构建号。受保护的 `production/stage-artifact` 检查来源、分支和远端 SHA，按摘要上传。VPS 的受限接收器和管理员发布入口独立校验文件白名单、压缩包大小和摘要。SSH 密钥只能绑定到受保护的任务。`live` 比对 `/opt/we-assistant-v3/.release-sha256` 和当前就绪状态。若 Jenkins 网络失败，先比对实际摘要和发布日志再决定是否重试。

## 管理员安装与回滚

1. 专用无登录用户 `we-assistant` 只写自己的状态目录。程序路径 `/opt/we-assistant-v3` 由 root 管理。安装 `deploy/we-assistant-v3.service`，确认 `/usr/local/bin/node`、状态目录和中转配置。首次安装需要校验过的 V3 初始程序目录；不再使用旧网关发布入口。
2. 将 `scripts/release.py`、`deploy/files.txt` 以原相对路径安装到 `/usr/local/lib/we-assistant/`，仅 root 可写。同步接收器所在目录的白名单。发布脚本、服务单元和接收器变更均需管理员单独安装，不能从应用发布包提权执行。生产要求支持 `mv --exchange --no-copy` 的 Linux。
3. `--validate SHA256` 仅校验固定候选包；`--activate SHA256` 在发布锁内检查五分钟内无临近或发送中的提醒，停机后备份代码和两份 SQLite，原子交换代码并验证 `127.0.0.1:18790/readyz` 中两个账号和调度器均就绪。失败自动换回上一版代码。保留 `/var/backups/we-assistant/v3-release-*` 的私密快照并限制访问。
4. 在 `journalctl -u we-assistant-publish.service` 找到 `Previous version` 后，管理员可执行 `python3 -I /usr/local/lib/we-assistant/scripts/release.py --restore VERSION`。只恢复代码，不回退微信游标、账号、提醒、记忆和聊天状态。数据库迁移只允许向后兼容的追加变更。不要用旧网关覆盖正式数据。
