import { names } from '../../core/config.mjs';
import { claim, dueReminders, finish } from './repository.mjs';
import { nextTime } from './time.mjs';

const concurrency = 4;

export async function deliver(database, routes, send, now = Date.now(), progress = () => {}) {
  const rows = dueReminders(database, now);
  async function worker() {
    while (rows.length) {
      const row = rows.shift();
      if (!claim(database, row)) { progress(); continue; }
      try {
        const target = routes.get(row.agent);
        let success = false;
        const sender = row.sender ? target?.partner : undefined;
        if (target?.owner === row.owner && (!row.sender || sender?.owner === row.sender)) {
          const label = sender ? names[sender.agent].reminder : '提醒';
          try { success = Boolean(await send(target, `${label}：${row.body}`)); } catch { success = false; }
        }
        const repeat = JSON.parse(row.repeat);
        finish(database, row, success, now, repeat && nextTime(repeat.time, repeat.weekdays, now));
      } finally {
        progress();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
}
