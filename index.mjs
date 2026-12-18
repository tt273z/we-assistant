import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const channel = 'openclaw-weixin';
const toolName = 'weixin_reminder';
const shanghai = 8 * 3600000;
const day = 86400000;
const databasePath = join(process.env.OPENCLAW_STATE_DIR || join(homedir(), '.openclaw'), 'weixin-reminders.sqlite');

function route(config, agent) {
  if (!['tt', 'partner'].includes(agent)) return;
  const target = config.cron?.agents?.[agent]?.delivery;
  if (target?.channel !== channel || !target.accountId || !target.to) return;
  const matches = config.bindings.filter(row => row.match.channel === channel && row.match.accountId === target.accountId);
  if (matches.length !== 1 || matches[0].agentId !== agent) return;
  const owner = createHash('sha256').update(JSON.stringify([agent, target.accountId, target.to])).digest('hex');
  return { ...target, agent, owner };
}

function counterpart(config, target) {
  const other = route(config, target.agent === 'tt' ? 'partner' : 'tt');
  if (other && other.accountId !== target.accountId && other.to !== target.to) return other;
}

export function identify(config, context) {
  const target = route(config, context.agentId);
  if (!target || context.backgroundRun) return;
  const key = `agent:${target.agent}:${channel}:${target.accountId}:direct:${target.to}`.toLowerCase();
  if (context.sessionKey?.toLowerCase() !== key) return;
  if (context.messageChannel && context.messageChannel !== channel) return;
  if (context.agentAccountId && context.agentAccountId !== target.accountId) return;
  if (context.requesterSenderId && context.requesterSenderId !== target.to) return;
  return { ...target, partner: counterpart(config, target) };
}

async function sendText(api, config, target, text) {
  const adapter = await api.runtime.channel.outbound.loadAdapter(channel);
  const result = await adapter?.sendText?.({ cfg: config, accountId: target.accountId, to: target.to, text });
  return result?.messageId;
}

const names = JSON.parse(readFileSync(new URL('./settings.local.json', import.meta.url), 'utf8'));
const relayPrefix = /^(?:请\s*)?(?:帮我\s*)?(?:(?:转告|告诉|转达给?|传话给|带话给)\s*([^，,：:\s]+)|(?:跟|和|对)\s*([^，,：:\s]+?)\s*说)(?=[，,：:\s]|$)/u;

function registerRelay(api) {
  const recent = new Map();
  api.on('before_dispatch', async (event, context) => {
    if (event.channel !== channel || event.isGroup || !context.accountId) return;
    const content = event.content?.trim() ?? '';
    const prefix = content.match(/^传话(?=[：:\s]|$)/u) ?? content.match(relayPrefix);
    if (!prefix) return;
    const config = api.runtime.config.current();
    const agentId = Object.keys(names).find(agent => route(config, agent)?.accountId === context.accountId);
    if (!agentId) return;
    const sender = identify(config, {
      agentId, sessionKey: context.sessionKey, messageChannel: event.channel,
      agentAccountId: context.accountId, requesterSenderId: context.senderId ?? event.senderId ?? context.conversationId
    });
    if (!sender || context.conversationId !== sender.to) return;
    if (!sender.partner) return { handled: true, text: '未发送，请先检查对方的微信绑定。' };
    const recipient = names[sender.partner.agent];
    const alias = prefix[1] ?? prefix[2];
    if (alias && !recipient.aliases.includes(alias)) return;
    const body = content.slice(prefix[0].length).replace(/^\s*[，,：:]?\s*/u, '');
    if (!body || event.replyToId || event.replyToIdFull || event.replyToBody || event.replyToIsQuote) {
      return { handled: true, text: '未发送。请单独发一条「传话：想说的话」，不要引用聊天记录。' };
    }
    if (body.length > 3500) return { handled: true, text: '这段话太长，未发送。请拆成几条传话。' };
    const messageId = event.messageId ?? context.messageId;
    const deliveryKey = messageId && `${sender.owner}:${messageId}`;
    const now = Date.now();
    for (const [id, expires] of recent) if (expires <= now) recent.delete(id);
    if (deliveryKey && recent.has(deliveryKey)) return { handled: true };
    if (deliveryKey) recent.set(deliveryKey, now + 600000);
    try {
      const sent = await sendText(api, config, sender.partner, `${names[sender.agent].relay}：${body}`);
      if (sent) return { handled: true, text: `已发给${recipient.label}。` };
    } catch {
      api.logger.warn('weixin-reminders: relay send unconfirmed');
    }
    return { handled: true, text: `未确认发送成功，请先和${recipient.label}核对，避免重复发送。` };
  }, { timeoutMs: 25000 });
}

function localTime(timestamp) {
  return new Date(timestamp + shanghai).toISOString().slice(0, 19).replace('T', ' ');
}

function nextTime(time, weekdays, now) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !Array.isArray(weekdays) || !weekdays.length ||
      !weekdays.every(value => Number.isInteger(value) && value >= 1 && value <= 7)) throw new Error('请给出北京时间 HH:mm 和星期（周一为 1，周日为 7）。');
  const [hour, minute] = time.split(':').map(Number);
  let candidate = Math.floor((now + shanghai) / day) * day - shanghai + (hour * 60 + minute) * 60000;
  while (candidate <= now || !weekdays.includes(new Date(candidate + shanghai).getUTCDay() || 7)) candidate += day;
  return candidate;
}

function schedule(params, now) {
  if ([params.afterSeconds, params.at, params.time].filter(value => value != null).length !== 1) throw new Error('请只选择一种时间。');
  if (params.time != null) {
    const weekdays = params.weekdays ?? [1, 2, 3, 4, 5, 6, 7];
    return { due: nextTime(params.time, weekdays, now), repeat: JSON.stringify({ time: params.time, weekdays }) };
  }
  if (params.weekdays != null) throw new Error('重复提醒请指定 time。');
  let due;
  if (Number.isInteger(params.afterSeconds) && params.afterSeconds > 0) due = now + params.afterSeconds * 1000;
  else if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(params.at)) {
    const local = params.at.replace('T', ' ');
    due = Date.parse(local.replace(' ', 'T') + '+08:00');
    if (Number.isFinite(due) && !localTime(due).startsWith(local)) throw new Error('无效日期。');
  }
  if (!Number.isSafeInteger(due) || due <= now || due > 8640000000000000 - shanghai) throw new Error('请填写未来的北京时间或正整数秒数。');
  return { due, repeat: null };
}

function openStore(path) {
  const database = new DatabaseSync(path);
  database.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, agent TEXT NOT NULL, body TEXT NOT NULL,
      due INTEGER NOT NULL, repeat TEXT, status TEXT NOT NULL DEFAULT 'pending', last_error INTEGER, sender TEXT
    );
    CREATE INDEX IF NOT EXISTS reminder_time ON reminders(status,due)`);
  if (!database.prepare('PRAGMA table_info(reminders)').all().some(column => column.name === 'sender')) {
    database.exec('ALTER TABLE reminders ADD COLUMN sender TEXT');
  }
  return database;
}

function describe(row, owner) {
  const direction = !row.sender ? 'self' : row.sender === owner ? 'to_partner' : 'from_partner';
  return { id: row.id, direction, text: row.body, beijingTime: localTime(row.due), repeat: JSON.parse(row.repeat), status: row.status,
    lastFailure: row.last_error ? localTime(row.last_error) : undefined };
}

function addReminder(database, owner, recipient, body, { due, repeat }) {
  const sender = recipient.owner === owner ? null : owner;
  const duplicate = database.prepare(`SELECT * FROM reminders WHERE owner=? AND sender IS ? AND body=? AND repeat IS ? AND status='pending' AND abs(due-?) < 1000`).get(recipient.owner, sender, body, repeat, due);
  if (duplicate) return describe(duplicate, owner);
  const id = randomUUID().slice(0, 8);
  const saved = database.prepare(`INSERT INTO reminders(id,owner,agent,body,due,repeat,sender)
    VALUES(?,?,?,?,?,?,?) RETURNING *`).get(id, recipient.owner, recipient.agent, body, due, repeat, sender);
  return describe(saved, owner);
}

export function manage(path, target, params, now = Date.now()) {
  const database = openStore(path);
  try {
    const { owner } = target;
    if (params.action === 'list') return database.prepare('SELECT * FROM reminders WHERE owner=? OR sender=? ORDER BY due').all(owner, owner).map(row => describe(row, owner));
    database.exec('BEGIN IMMEDIATE');
    const read = database.prepare('SELECT * FROM reminders WHERE id=? AND (owner=? OR sender=?)');
    const previous = params.action === 'add' ? null : read.get(params.id || '', owner, owner);
    if (params.action !== 'add' && !previous) throw new Error('未找到你的这条提醒。');
    if (previous?.status === 'sending') throw new Error('正在发送，无法更改。');
    if (params.action === 'cancel') {
      database.prepare('DELETE FROM reminders WHERE id=? AND (owner=? OR sender=?)').run(params.id, owner, owner);
      database.exec('COMMIT');
      return { cancelled: params.id };
    }
    if (!['add', 'update'].includes(params.action)) throw new Error('无效操作。');
    if (previous?.sender && previous.sender !== owner) throw new Error('收到的情侣提醒可取消，只有创建者能修改。');
    if (previous && params.recipient != null) throw new Error('修改时请省略收件人，已有提醒不能转发。');
    const body = (params.text ?? previous?.body ?? '').trim();
    if (!body || body.length > 500) throw new Error('请提供不超过 500 字的提醒内容。');
    const timing = previous && params.time == null && params.afterSeconds == null && params.at == null && params.weekdays == null ? previous : schedule(params, now);
    if (timing.due <= now) throw new Error('请重新指定提醒时间。');
    let result;
    if (previous) {
      const saved = database.prepare(`UPDATE reminders SET body=?,due=?,repeat=?,status='pending',last_error=NULL
        WHERE id=? AND COALESCE(sender,owner)=? RETURNING *`).get(body, timing.due, timing.repeat, previous.id, owner);
      result = describe(saved, owner);
    } else {
      const recipient = params.recipient ?? 'self';
      if (!['self', 'partner', 'both'].includes(recipient)) throw new Error('只支持本人、伴侣或两人。');
      if (recipient !== 'self' && !target.partner) throw new Error('伴侣微信绑定不可用，未保存提醒。');
      const recipients = recipient === 'both' ? [target, target.partner] : [recipient === 'partner' ? target.partner : target];
      const saved = recipients.map(item => addReminder(database, owner, item, body, timing));
      result = saved.length === 1 ? saved[0] : { reminders: saved };
    }
    database.exec('COMMIT');
    return result;
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
    database.close();
  }
}

export async function deliver(database, config, send, now = Date.now()) {
  const due = database.prepare(`SELECT * FROM reminders WHERE status='pending' AND due<=? ORDER BY due LIMIT 20`).all(now);
  for (const row of due) {
    if (!database.prepare(`UPDATE reminders SET status='sending' WHERE id=? AND due=? AND body=? AND status='pending'`).run(row.id, row.due, row.body).changes) continue;
    const target = route(config, row.agent);
    let success = false;
    const sender = row.sender && target ? counterpart(config, target) : undefined;
    if (target?.owner === row.owner && (!row.sender || sender?.owner === row.sender)) {
      const label = sender ? names[sender.agent].reminder : '提醒';
      try { success = Boolean(await send(target, `${label}：${row.body}`)); } catch { success = false; }
    }
    if (row.repeat) {
      const { time, weekdays } = JSON.parse(row.repeat);
      database.prepare(`UPDATE reminders SET status='pending',due=?,last_error=? WHERE id=?`).run(nextTime(time, weekdays, now), success ? null : now, row.id);
    } else if (success) database.prepare('DELETE FROM reminders WHERE id=?').run(row.id);
    else database.prepare(`UPDATE reminders SET status='failed',last_error=? WHERE id=?`).run(now, row.id);
  }
}

const parameters = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: ['add', 'list', 'update', 'cancel'] },
    recipient: { type: 'string', enum: ['self', 'partner', 'both'], description: '仅创建时填写。默认 self 提醒自己，明确提醒伴侣用 partner，提醒我们俩用 both。' },
    id: { type: 'string', description: '修改或取消时使用 list 返回的对应提醒 ID' },
    text: { type: 'string', description: '到点直接发送的提醒正文' },
    afterSeconds: { type: 'integer', minimum: 1, description: '延迟多少秒，例如两分钟为 120' },
    at: { type: 'string', description: '一次性北京时间 YYYY-MM-DD HH:mm' },
    time: { type: 'string', description: '周期提醒北京时间 HH:mm' },
    weekdays: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 }, description: '周一到周日为1到7，配合time使用，省略则每天' }
  }
};

export default {
  id: 'weixin-reminders',
  name: 'we-assistant',
  register(api) {
    registerRelay(api);
    api.registerTool(context => ({
      name: toolName, label: '微信个人和情侣提醒', parameters,
      description: '管理微信定时文字提醒。只在明确要求时给伴侣或双方创建。一次性用 afterSeconds 或 at，重复用 time 和可选 weekdays。list 返回 self 本人、to_partner 发给伴侣、from_partner 收到的提醒。',
      async execute(_callId, params) {
        const config = context.getRuntimeConfig?.() ?? context.config ?? api.config;
        const target = identify(config, context);
        if (!target) throw new Error('仅支持已绑定的本人微信私聊。');
        const details = manage(databasePath, target, params);
        return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
      }
    }), { name: toolName, optional: true });
    let database;
    api.registerService({
      id: 'weixin-reminders', apiVersion: 2,
      reload: { configPrefixes: ['cron.agents', 'bindings', 'channels.openclaw-weixin'] },
      start({ config, logger, scheduler }) {
        database = openStore(databasePath);
        database.prepare(`UPDATE reminders SET status='uncertain',last_error=? WHERE status='sending' AND due<?`).run(Date.now(), Date.now() - 120000);
        const send = (target, text) => sendText(api, config, target, text);
        scheduler.schedule({ id: 'due', delayMs: 1000, everyMs: 1000, run: async () => {
          try { await deliver(database, config, send); } catch { logger.error('weixin-reminders: scheduler error'); }
        } });
        logger.info('weixin-reminders: scheduler ready');
      },
      stop() { database?.close(); }
    });
  }
};
