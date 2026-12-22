import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from './core/database.mjs';
import { recoverUncertain } from './modules/reminder/repository.mjs';
import { deliver } from './modules/reminder/scheduler.mjs';
import { routing } from './core/identity.mjs';
import { createAssistant } from './agent/assistant.mjs';
import { openRuntime } from './runtime.mjs';
import { createResponses, createWeixin } from './transport.mjs';
import { createTyping } from './weixin/typing.mjs';

export function createService({ directory, accounts, baseUrl, key, report = () => {} }) {
  const routes = routing(accounts);
  const path = join(directory, 'weixin-reminders.sqlite');
  const respond = createResponses(baseUrl, key);
  if (new Set(accounts.map(account => account.token)).size !== accounts.length) throw new Error('Duplicate credential');
  const monitor = new Map();
  const bindings = accounts.map(account => {
    const request = createWeixin(account);
    return { ...account, request, heartbeat: () => monitor.set(account.agent, Date.now()),
      typing: createTyping(account.peer, request, report) };
  });
  async function notify(target, text) {
    const bound = accounts.find(account => account.accountId === target.accountId && account.peer === target.to && account.agent === target.agent);
    if (!bound) throw new Error('Unbound recipient');
    await runtime.clients.get(bound.accountId).notify(text);
    return true;
  }
  const database = openStore(path);
  let runtime;
  try {
    const onTurn = createAssistant({ accounts, routes, relay: { baseUrl, key }, store: database, respond, notify, report });
    runtime = openRuntime({ path: join(directory, 'sessions.sqlite'), accounts: bindings, onTurn, report });
  } catch (error) {
    database.close();
    throw error;
  }
  let lastTick = 0;
  let lastRecover = 0;
  const tick = async () => {
    const now = Date.now();
    if (!lastRecover || now - lastRecover >= 30_000) {
      recoverUncertain(database, now);
      lastRecover = now;
    }
    lastTick = Date.now();
    await deliver(database, routes, notify, Date.now(), () => { lastTick = Date.now(); });
    lastTick = Date.now();
  };

  async function watch(account, signal) {
    const client = runtime.clients.get(account.accountId);
    const lifecycle = action => account.request(`msg/notify${action}`, {}, AbortSignal.timeout(5000))
      .catch(() => report({ event: 'lifecycle_error', action }));
    await lifecycle('start');
    let failures = 0;
    try {
      while (!signal.aborted) {
        const start = Date.now();
        try {
          const outcomes = await client.poll(signal);
          monitor.set(account.agent, Date.now());
          failures = 0;
          for (const outcome of outcomes) if (outcome !== 'sent') report({ event: outcome });
          if (!outcomes.length && Date.now() - start < 500) await delay(500, undefined, { signal });
        } catch (error) {
          if (signal.aborted) break;
          failures++;
          const expired = error.code === 'EXPIRED' || error.status === 401 || error.status === 403;
          if (expired || failures >= 3) monitor.delete(account.agent);
          report({ event: expired ? 'login_required' : 'poll_failed', agent: account.agent, status: error.status });
          if (expired) break;
          await delay(Math.min(30_000, 1000 * 2 ** Math.min(5, failures)), undefined, { signal }).catch(() => {});
        }
      }
    } finally {
      monitor.delete(account.agent);
      await account.typing.drain();
      await lifecycle('stop');
    }
  }

  async function schedule(signal) {
    while (!signal.aborted) {
      try { await tick(); } catch { report({ event: 'scheduler_error' }); }
      await delay(1000, undefined, { signal }).catch(() => {});
    }
  }

  function health() {
    const now = Date.now();
    const running = [...monitor.values()].filter(time => now - time < 150_000).length;
    return { ready: now - lastTick < 60_000 && running === accounts.length, running, expected: accounts.length };
  }

  return {
    poll: (accountId, signal) => runtime.clients.get(accountId).poll(signal), tick, health,
    async serve(port, signal) {
      const server = createServer((request, response) => {
        if (request.method !== 'GET' || request.url !== '/readyz') return response.writeHead(404).end();
        const result = health();
        response.writeHead(result.ready ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      });
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      report({ event: 'listening', port: server.address().port });
      try {
        await Promise.all([schedule(signal), ...bindings.map(account => watch(account, signal))]);
      } finally {
        server.close();
      }
    },
    close() { runtime.close(); database.close(); }
  };
}
