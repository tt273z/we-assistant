# we-assistant V3 独立文字服务

Node.js 24.24.0，运行时不需要 npm 包或 OpenClaw。仅限已绑定的单人或双人私聊纯文本。支持 GPT Responses、即时传话、长期记忆、共同清单、提醒和带引用查证。暂不处理群消息、引用、图片、文件、语音和视频；这些消息会跳过，不会自动交回 V2。

通过身份、文本及去重检查的来信会异步请求微信输入提示，按绑定隔离缓存票据，长回复每隔约五秒刷新，发送结束或失败时取消。`typing` 日志只表示接口结果，不能证明对方客户端一定显示。明确的单条完成指令（例如「《星际穿越》看完了」）精确匹配共同待看电影时直接更新并回复，无需调用模型。未命中、附带其他请求或存在歧义时仍走模型。

## 模型调用

主对话保持 `gpt-6.3-astra`、`medium` 和 `store: false`。规则及工具定义保持稳定；当前北京时间只插入本轮用户消息之前，使用按绑定分开的 `prompt_cache_key` 辅助中转复用前缀。缓存命中取决于上游，不缓存业务查询结果或用户回复来代替实时操作。

明确指令如「把《星际穿越》加入我们的待看片单」「看看我们的待看片单」直接查库。单部共同电影无备注、无通知的新增在同一事务里查重并保存，已存在的备注与完成状态不变，重新加入已看影片需要确认。询问、否定、多项任务和附带通知等其他说法仍交由模型理解。

`confirmOnly: true` 表示仅需本地回执，适用于单项新增、完整一页的共同待看/已看片单，或查到唯一记录后按相同 ID 修改的场景。其余情况由模型生成回复，不截断分页、推荐或复合任务。单轮内，成功写入后清空之前的查询缓存，但保留已执行写操作的防重记录。查证后或遇到完全重复的工具调用时，下一次请求只允许生成最终答案，服务端也拒绝额外工具调用。

用随机 `turnId` 关联同一条消息的 `model`、`tool` 和 `reply` 事件。`model.elapsedMs` 为一次主模型请求总耗时；`inputTokens` 已包含 `cachedTokens`，后者缺失代表上游未上报。`tool.action` 只记录已校验的操作类型，`tool.direct` 表示是否直接回执，`tool_reused` 表示未重复执行。`watchlist` 表示片单指令未走模型；`reply.totalMs` 从微信消息创建到发送确认。日志不记录请求正文或缓存键。

## 构建与隔离验证

在仓库根目录执行：

```sh
npm run check && npm test
npm run build
node --max-old-space-size=128 v3/bench.mjs
```

`dist/` 是唯一发布目录。Jenkins 只归档并发布 V3，运行包不含私有配置、数据库、离线迁移脚本、systemd 单元或服务端发布脚本。部署入口见仓库根目录 README。

基准脚本仅在源码树中运行。两个模拟账号通过本机回环 HTTP 模拟轮询、模型和发送，使用独立临时 SQLite，运行 1,000 条并检查 `/readyz` 和停机。P50/P95 从模拟收件到模拟发送返回 HTTP 头，不包括真实微信链路和模型。V8 老生代上限 128 MiB 并非整个进程的内存上限。正式验收应在同一机器比较新旧服务的 `MemoryCurrent`、`MemoryPeak`、`MemorySwapCurrent` 和微信收发时间，至少观察 24 小时，目标是文字场景常驻服务约 200 MiB、普通短回复平均不超过 5 秒。

## 独立测试账号启动

优先使用从未绑定给 V2 的测试账号。只在本人可信终端扫码，勿将链接、验证码、登录输出或密钥发到聊天、日志、Git 或 Jenkins。登录使用[腾讯插件协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)的本人绑定路径，可选安装本地 `qrencode` 显示二维码；已绑定重定向、实名代绑定等状态不自动处理。正式迁移应使用下节导入流程，不能把现有两个账号当作全新用户重绑。

```sh
umask 077
export WE_V3_DIR="$HOME/.we-assistant-test"
mkdir -m 700 "$WE_V3_DIR"
cp config.example.json "$WE_V3_DIR/settings.local.json"
chmod 600 "$WE_V3_DIR/settings.local.json"
node v3/login.mjs "$WE_V3_DIR/tt.local.json"
```

在该目录中创建 `v3.local.json`（权限 0600），替换为自己的 HTTPS Responses 中转根地址，不含 `/responses`。若要测试两个独立账号，为 `partner` 单独扫码生成 `partner.local.json`，在 `agents` 加入 `"partner"`。可选的 `names-tt.md`、`names-partner.md` 只放该账号的称呼说明，不放令牌或其他秘密。账号字段 `accountId`、`peer` 决定长期数据归属，不可随意修改。

```json
{ "agents": ["tt"], "baseUrl": "https://relay.example.org/v1", "port": 18790 }
```

在私有环境中设置 `WE_RELAY_KEY`，确认没有其他程序轮询同一账号，再运行：

```sh
node v3/main.mjs check
WE_V3_EXCLUSIVE=yes node --max-old-space-size=128 v3/main.mjs serve
```

`check` 只校验本地配置，不验证上游凭证。`serve` 会实际轮询和发送并可能产生模型费用。另一终端执行 `curl -fsS http://127.0.0.1:18790/readyz`。就绪要求所有账号近期轮询成功、调度器完成过检查，不代表能成功推理或已送达。`login_required` 意味着需停机检查账号并重新授权，不能无条件重试。日志不记录消息原文或令牌。停止时用 SIGTERM，等待正在处理的请求结束。

## 仅首次从 V2 导入

仅适用于尚未运行过 V3 的系统。已有 V3 数据目录时不要重复导入。离线工具 `scripts/handoff.mjs` 不在生产归档中。

1. 先用测试账号确认真实收发、过期处理、双向传话、私人隔离、共享记录、主动定时通知和进程重启。冻结 V2 发布，选择无会话、无临近提醒的窗口。记录原有服务启动策略。备份原配置、凭证、游标、上下文令牌和数据库，私有快照必须限制权限。
2. 取得发布锁 `/run/we-assistant-release.lock`，**停用 V2 后再导入**。禁止双轮询和双调度。导入命令只接受全新目标目录，不会停止、升级或覆盖原服务。它只复制业务库、两个绑定和必要配置，不带走 OpenClaw 历史消息或短期上下文。V3 启动后最多向模型发送最近四轮成功问答和当前消息。

```sh
node scripts/handoff.mjs from-v2 /home/openclaw/.openclaw /var/lib/we-assistant-v3 /opt/weixin-reminders /etc/openclaw/we-assistant
```

3. 使用无登录权限的专用用户 `we-assistant`，将新状态目录及内容归其所有（目录 0700，文件 0600），程序只读安装至 `/opt/we-assistant-v3`。`/etc/we-assistant-v3/relay.env` 使用 `WE_RELAY_KEY`，root 0600。使用 `deploy/we-assistant-v3.service`，核对 Node 路径，先 `systemd-analyze verify`。停用并阻止旧网关启动后再启用 V3。
4. `systemctl start we-assistant-v3` 后检查服务、`/readyz`、收到消息和双向投递。按同类问题比较 `model` 和 `reply` 日志中的耗时与用量；主动发送依赖有效的微信上下文令牌。确认稳定后再切换开机启动策略。保留原 V2 程序及备份。

## 跨架构应急导出（不是日常版本回滚）

先冻结收发、停止 V3 并确认 V2 仍停止。保留 V3 状态快照。使用新的空路径（目录尚不存在）生成回退材料：

```sh
node scripts/handoff.mjs back-to-v2 /var/lib/we-assistant-v3 /var/backups/we-assistant/v3-return /home/openclaw/.openclaw
```

脚本检查原始绑定和双端账号一致性，将最新业务库、两个收件游标、上下文令牌写入独立目录。**不会覆盖原状态**。管理员需先核对备份，在两边均停机且无打开的 SQLite 连接时，用 SQLite 恢复工具将新库恢复到原业务库，原子替换对应 `.sync.json` 和 `.context-tokens.json`，恢复属主和权限。不要混用旧 WAL、直接恢复陈旧提醒或回退到旧游标。再启动 V2，运行原健康检查并确认双账号消息。V3 的短期聊天历史不回灌 V2。

交接会拒绝五分钟内待发或发送中的提醒。发送回执丢失时，V3 记录 `uncertain`，不自动重发；回退前须人工核对并解决。已处理消息按账号保留最近约一万条去重记录，不保证服务端无限期重放或网络故障下恰好送达。交接出错时不要使用残缺目录或自动重试有副作用的操作。
