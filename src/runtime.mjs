import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const historyLimit = 4;

export function parseUpdates(raw) {
  return JSON.parse(raw, (key, value, context) => {
    if (key === 'message_id' && typeof value === 'number') return context.source;
    return value;
  });
}

function incomingText(message, peer) {
  if (!message || message.from_user_id !== peer || message.group_id || message.message_type !== 1) return;
  if (message.delete_time_ms || (message.message_state != null && message.message_state !== 2)) return;
  if (typeof message.message_id !== 'string' || !message.message_id.trim()) return;
  if (typeof message.context_token !== 'string' || !message.context_token.trim()) return;
  if (!Array.isArray(message.item_list) || message.item_list.length !== 1) return;
  const item = message.item_list[0];
  if (item?.type !== 1 || item.ref_msg || item.is_completed === false) return;
  const text = item.text_item?.text;
  if (typeof text === 'string' && text.length <= 4000) return text.trim();
}

export function answerText(response) {
  if (response?.status !== 'completed' || !Array.isArray(response.output)) throw new Error('Incomplete model response');
  const answer = response.output.filter(item => item.type === 'message' && item.role === 'assistant')
    .flatMap(item => item.content ?? []).filter(item => item.type === 'output_text' && typeof item.text === 'string')
    .map(item => item.text).join('\n').trim();
  if (!answer || answer.length > 3500) throw new Error('Invalid reply length');
  return answer;
}

export function checkWechat(response) {
  if (response?.ret === -14 || response?.errcode === -14) {
    throw Object.assign(new Error('Weixin session expired'), { code: 'EXPIRED' });
  }
  if (response?.message_id && response.ret == null && response.errcode == null) return;
  if ((response?.ret ?? response?.errcode) !== 0 || (response.errcode ?? 0) !== 0) {
    throw new Error('Weixin request not confirmed');
  }
}

export function openRuntime({ path, accounts, onTurn, report = () => {} }) {
  if (typeof onTurn !== 'function') throw new Error('Missing turn handler');
  if (!accounts.length || accounts.some(({ accountId, peer, request }) =>
    !accountId?.trim() || !peer?.trim() || typeof request !== 'function') ||
    new Set(accounts.map(account => account.accountId)).size !== accounts.length ||
    new Set(accounts.map(account => account.peer)).size !== accounts.length) {
    throw new Error('Invalid or ambiguous binding');
  }
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA locking_mode=EXCLUSIVE;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS sessions (owner TEXT PRIMARY KEY, cursor TEXT NOT NULL, token TEXT);
    CREATE TABLE IF NOT EXISTS turns (
      seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, message_id TEXT NOT NULL,
      state TEXT NOT NULL, question TEXT, answer TEXT, UNIQUE(owner, message_id)
    );
    CREATE INDEX IF NOT EXISTS history ON turns(owner, state, seq);
    COMMIT;
  `);
  const session = database.prepare('SELECT cursor, token FROM sessions WHERE owner = ?');
  const cursor = database.prepare(`INSERT INTO sessions(owner, cursor) VALUES (?, ?)
    ON CONFLICT(owner) DO UPDATE SET cursor = excluded.cursor`);
  const previous = database.prepare(`SELECT question, answer FROM turns WHERE owner = ? AND state = 'sent'
    ORDER BY seq DESC LIMIT ?`);
  const reserve = database.prepare(`INSERT INTO turns(owner, message_id, state) VALUES (?, ?, 'sending')
    ON CONFLICT(owner, message_id) DO NOTHING`);
  const delivered = database.prepare(`UPDATE turns SET state = 'sent', question = ?, answer = ? WHERE seq = ?`);
  const forget = database.prepare(`UPDATE turns SET state = 'done', question = NULL, answer = NULL
    WHERE owner = ? AND state = 'sent' AND seq NOT IN
    (SELECT seq FROM turns WHERE owner = ? AND state = 'sent' ORDER BY seq DESC LIMIT ?)`);
  const token = database.prepare(`INSERT INTO sessions(owner, cursor, token) VALUES (?, '', ?)
    ON CONFLICT(owner) DO UPDATE SET token = excluded.token`);
  const known = database.prepare('SELECT state FROM turns WHERE owner = ? AND message_id = ?');
  const updateState = database.prepare('UPDATE turns SET state = ? WHERE seq = ?');
  const prune = database.prepare(`DELETE FROM turns WHERE owner = ? AND state = 'done' AND seq <
    (SELECT seq FROM turns WHERE owner = ? ORDER BY seq DESC LIMIT 1 OFFSET 9999)`);
  const seed = database.prepare('INSERT OR IGNORE INTO sessions(owner, cursor, token) VALUES (?, ?, ?)');
  database.exec("UPDATE turns SET state = 'uncertain' WHERE state = 'sending'");

  function bind({ accountId, peer, request, typing, heartbeat, initialCursor = '', initialToken = null }) {
    const owner = JSON.stringify([accountId, peer]);
    seed.run(owner, initialCursor, initialToken);
    let busy = false;
    let pollTimeout = 35_000;
    async function send(contextToken, text) {
      const response = await request('sendmessage', { msg: {
        to_user_id: peer, from_user_id: '', client_id: randomUUID(), message_type: 2, message_state: 2,
        context_token: contextToken, item_list: [{ type: 1, text_item: { text } }]
      } }, AbortSignal.timeout(15_000));
      checkWechat(response);
    }

    async function handle(message) {
      heartbeat?.();
      const text = incomingText(message, peer);
      if (!text) return 'ignored';
      const prior = known.get(owner, message.message_id);
      if (prior) return prior.state === 'uncertain' ? 'uncertain' : 'duplicate';
      const stopTyping = typing?.start(message.context_token);
      try {
        return await reply(message, text);
      } finally {
        stopTyping?.();
      }
    }

    async function reply(message, text) {
      const turnId = randomUUID();
      const input = previous.all(owner, historyLimit).reverse().flatMap(turn => [
        { role: 'user', content: turn.question }, { role: 'assistant', content: turn.answer }
      ]);
      input.push({ role: 'user', content: text });
      const start = performance.now();
      token.run(owner, message.context_token);
      let claim;
      const reserveTurn = () => {
        if (claim) return;
        claim = reserve.run(owner, message.message_id);
        if (!claim.changes) throw new Error('Turn already reserved');
      };
      let answer;
      try {
        answer = await onTurn({ accountId, input, reserveTurn, turnId, signal: AbortSignal.timeout(90_000) });
        if (typeof answer !== 'string' || !answer.trim() || answer.length > 3500) throw new Error('Invalid answer');
      } catch (error) {
        if (!claim?.changes) throw error;
        report({ event: 'turn_failed', turnId });
        answer = '本次处理未能确认完成。涉及提醒、清单或传话时，请先核对结果，避免重复操作。';
      }
      reserveTurn();
      const sendStart = performance.now();
      try {
        await send(message.context_token, answer);
      } catch (error) {
        updateState.run('uncertain', claim.lastInsertRowid);
        if (error.code === 'EXPIRED') throw error;
        return 'uncertain';
      }
      delivered.run(text, answer, claim.lastInsertRowid);
      forget.run(owner, owner, historyLimit);
      if (claim.lastInsertRowid % 100 === 0) for (const account of accounts) {
        const key = JSON.stringify([account.accountId, account.peer]);
        prune.run(key, key);
      }
      report({ event: 'reply', turnId, processingMs: Math.round(sendStart - start), sendMs: Math.round(performance.now() - sendStart),
        totalMs: Number.isSafeInteger(message.create_time_ms) ? Date.now() - message.create_time_ms : undefined });
      return 'sent';
    }

    async function poll(signal) {
      if (busy) throw new Error('Account already polling');
      busy = true;
      try {
        const timeout = AbortSignal.timeout(pollTimeout);
        const response = await request('getupdates', {
          get_updates_buf: session.get(owner)?.cursor ?? ''
        }, signal ? AbortSignal.any([signal, timeout]) : timeout);
        heartbeat?.();
        if (response?.ret != null || response?.errcode != null || !response?.get_updates_buf) checkWechat(response);
        if (Number.isInteger(response.longpolling_timeout_ms)) {
          pollTimeout = Math.min(60_000, Math.max(5000, response.longpolling_timeout_ms));
        }
        const messages = response.msgs ?? [];
        if (!Array.isArray(messages)) throw new Error('Invalid update batch');
        const outcomes = [];
        for (const message of messages) outcomes.push(await handle(message));
        if (typeof response.get_updates_buf === 'string' && response.get_updates_buf) {
          cursor.run(owner, response.get_updates_buf);
        }
        return outcomes;
      } finally {
        busy = false;
      }
    }

    async function notify(text) {
      const latest = session.get(owner);
      if (!latest?.token) throw new Error('Missing context');
      if (typeof text !== 'string' || !text.trim() || text.length > 3500) throw new Error('Invalid notification');
      await send(latest.token, text);
    }

    return { poll, notify };
  }

  const clients = new Map(accounts.map(account => [account.accountId, bind(account)]));
  return { clients, close: () => database.close() };
}
