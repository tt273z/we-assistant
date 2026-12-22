import { randomUUID } from 'node:crypto';
import { withStore } from '../../core/database.mjs';
import { localTime, schedule } from './time.mjs';

function describe(row, owner) {
  const direction = !row.sender ? 'self' : row.sender === owner ? 'to_partner' : 'from_partner';
  return { id: row.id, direction, text: row.body, beijingTime: localTime(row.due), repeat: JSON.parse(row.repeat), status: row.status,
    lastFailure: row.last_error ? localTime(row.last_error) : undefined };
}

function addReminder(database, owner, recipient, body, { due, repeat }) {
  const sender = recipient.owner === owner ? null : owner;
  const duplicate = database.prepare(`SELECT * FROM reminders WHERE owner=? AND sender IS ? AND body=? AND repeat IS ? AND status='pending' AND abs(due-?) < 1000`).get(recipient.owner, sender, body, repeat, due);
  if (duplicate) return describe(duplicate, owner);
  const insert = database.prepare(`INSERT INTO reminders(id,owner,agent,body,due,repeat,sender)
    VALUES(?,?,?,?,?,?,?) RETURNING *`);
  for (let attempt = 0; ; attempt++) {
    const id = randomUUID().replace(/-/g, '').slice(0, 16);
    try {
      const saved = insert.get(id, recipient.owner, recipient.agent, body, due, repeat, sender);
      return describe(saved, owner);
    } catch (error) {
      if (attempt >= 2 || !/UNIQUE constraint failed: reminders\.id/.test(error.message ?? '')) throw error;
    }
  }
}

export function manage(store, target, params, now = Date.now()) {
  return withStore(store, database => {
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
  });
}

export function recoverUncertain(database, now) {
  database.prepare(`UPDATE reminders SET status='uncertain',last_error=? WHERE status='sending' AND due<?`).run(now, now - 120000);
}

export function dueReminders(database, now) {
  return database.prepare(`SELECT id, owner, agent, sender, body, due, repeat
    FROM reminders WHERE status='pending' AND due<=? ORDER BY due LIMIT 20`).all(now);
}

export function claim(database, row) {
  return database.prepare(`UPDATE reminders SET status='sending' WHERE id=? AND due=? AND body=? AND repeat IS ? AND status='pending'`)
    .run(row.id, row.due, row.body, row.repeat).changes === 1;
}

export function finish(database, row, success, now, nextDue) {
  if (nextDue != null) {
    database.prepare(`UPDATE reminders SET status='pending',due=?,last_error=? WHERE id=?`).run(nextDue, success ? null : now, row.id);
  } else if (success) database.prepare('DELETE FROM reminders WHERE id=?').run(row.id);
  else database.prepare(`UPDATE reminders SET status='failed',last_error=? WHERE id=?`).run(now, row.id);
}
