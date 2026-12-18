import { databasePath, names } from '../../core/config.mjs';
import { openStore } from '../../core/database.mjs';
import { counterpart, route } from '../../core/identity.mjs';
import { sendText } from '../../core/weixin.mjs';
import { claim, dueReminders, finish, recoverUncertain } from './repository.mjs';
import { nextTime } from './time.mjs';

export async function deliver(database, config, send, now = Date.now()) {
  for (const row of dueReminders(database, now)) {
    if (!claim(database, row)) continue;
    const target = route(config, row.agent);
    let success = false;
    const sender = row.sender && target ? counterpart(config, target) : undefined;
    if (target?.owner === row.owner && (!row.sender || sender?.owner === row.sender)) {
      const label = sender ? names[sender.agent].reminder : '提醒';
      try { success = Boolean(await send(target, `${label}：${row.body}`)); } catch { success = false; }
    }
    const repeat = JSON.parse(row.repeat);
    finish(database, row, success, now, repeat && nextTime(repeat.time, repeat.weekdays, now));
  }
}

export function registerScheduler(api) {
  let database;
  api.registerService({
    id: 'weixin-reminders', apiVersion: 2,
    reload: { configPrefixes: ['cron.agents', 'bindings', 'channels.openclaw-weixin'] },
    start({ config, logger, scheduler }) {
      database = openStore(databasePath);
      recoverUncertain(database, Date.now());
      const send = (target, text) => sendText(api, config, target, text);
      scheduler.schedule({ id: 'due', delayMs: 1000, everyMs: 1000, run: async () => {
        try { await deliver(database, config, send); } catch { logger.error('weixin-reminders: scheduler error'); }
      } });
      logger.info('weixin-reminders: scheduler ready');
    },
    stop() { database?.close(); }
  });
}
