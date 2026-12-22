import { names } from '../../core/config.mjs';
import { claim, dueReminders, finish } from './repository.mjs';
import { nextTime } from './time.mjs';

export async function deliver(database, routes, send, now = Date.now()) {
  for (const row of dueReminders(database, now)) {
    if (!claim(database, row)) continue;
    const target = routes.get(row.agent);
    let success = false;
    const sender = row.sender ? target?.partner : undefined;
    if (target?.owner === row.owner && (!row.sender || sender?.owner === row.sender)) {
      const label = sender ? names[sender.agent].reminder : '提醒';
      try { success = Boolean(await send(target, `${label}：${row.body}`)); } catch { success = false; }
    }
    const repeat = JSON.parse(row.repeat);
    finish(database, row, success, now, repeat && nextTime(repeat.time, repeat.weekdays, now));
  }
}
