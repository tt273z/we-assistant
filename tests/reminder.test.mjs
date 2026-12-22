import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
import { openStore } from '../src/core/database.mjs';
import { routing } from '../src/core/identity.mjs';
import { manage } from '../src/modules/reminder/repository.mjs';
const { deliver } = await import('../src/modules/reminder/scheduler.mjs');

test('recurring partner reminders are claimed once; receiver can cancel but not edit', async test => {
  const { routes, path, first, second } = fixture(test);
  const now = Date.parse('2026-12-16T09:59:00Z');
  const add = { action: 'add', text: '喝水', time: '18:00', weekdays: [3], recipient: 'partner' };
  const { id } = manage(path, first, add, now);
  assert.equal(manage(path, first, add, now).id, id);
  assert.throws(() => manage(path, second, { action: 'update', id, text: 'x' }, now));
  const database = openStore(path);
  test.after(() => database.close());
  const sent = [];
  const tick = () => deliver(database, routes, async (target, text) => sent.push([target.to, text]), now + 60000);
  await Promise.all([tick(), tick()]);
  assert.deepEqual(sent, [[second.to, '甲提醒：喝水']]);
  assert.equal(manage(path, first, { action: 'list' })[0].beijingTime, '2026-12-23 18:00:00');
  assert.equal(manage(path, second, { action: 'cancel', id }).cancelled, id);
});

test('changed binding fails closed without sending to a replacement', async test => {
  const { accounts, path, first } = fixture(test);
  manage(path, first, { action: 'add', recipient: 'partner', text: 'hello', afterSeconds: 2 }, 1000);
  accounts[1].peer = 'different';
  const database = openStore(path);
  test.after(() => database.close());
  let calls = 0;
  await deliver(database, routing(accounts), () => ++calls, 3000);
  assert.equal(calls, 0);
  assert.equal(manage(path, first, { action: 'list' })[0].status, 'failed');
});

test('due reminders are delivered with bounded concurrency and report progress', async test => {
  const { routes, path, first } = fixture(test);
  const now = Date.parse('2026-12-16T09:59:00Z');
  for (let index = 0; index < 4; index++) manage(path, first, { action: 'add', text: `r${index}`, afterSeconds: 2 }, now);
  const database = openStore(path);
  test.after(() => database.close());
  const pending = [];
  let active = 0;
  let peak = 0;
  let progress = 0;
  const run = deliver(database, routes, (target, text) => new Promise(resolve => {
    active++;
    peak = Math.max(peak, active);
    pending.push(() => { active--; resolve(true); });
  }), now + 2000, () => progress++);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(active, 4);
  while (pending.length) pending.shift()();
  await run;
  assert.equal(peak, 4);
  assert.equal(progress, 4);
});
