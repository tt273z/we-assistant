import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixture } from './fixtures.mjs';
import { backToV2, fromV2 } from '../scripts/handoff.mjs';
import { openRuntime } from '../src/runtime.mjs';
const { memory } = await import('../src/modules/memory/repository.mjs');
const { manage } = await import('../src/modules/reminder/repository.mjs');

function state(test) {
  const { first, second, path } = fixture(test);
  const config = { cron: { agents: {} }, bindings: [], models: { providers: {
    relay: { api: 'openai-responses', baseUrl: 'https://relay.example.org/v1' }
  } } };
  const old = dirname(path);
  const next = join(old, 'new');
  const restored = join(old, 'restored');
  const store = directory => join(directory, 'weixin-reminders.sqlite');
  const save = (file, data) => writeFileSync(join(old, file), JSON.stringify(data));
  save('settings.local.json', {});
  mkdirSync(join(old, 'openclaw-weixin/accounts'), { recursive: true });
  for (const target of [first, second]) {
    const match = { accountId: target.accountId, channel: 'openclaw-weixin' };
    config.cron.agents[target.agent] = { delivery: { ...match, to: target.to } };
    config.bindings.push({ agentId: target.agent, match });
    const prefix = `openclaw-weixin/accounts/${target.accountId}`;
    save(`${prefix}.json`, { token: `key-${target.agent}`, userId: target.to });
    save(`${prefix}.sync.json`, { get_updates_buf: 'old' });
    save(`${prefix}.context-tokens.json`, { [target.to]: 'old-context' });
    save(`names-${target.agent}.md`, 'test');
  }
  save('openclaw.json', config);
  memory(store(old), first, { action: 'save', key: 'private', category: 'test' });
  return { old, next, restored, store, first, second };
}

test('V3 offline round trip preserves identity, writes, reminders, cursor and context without touching the original', async test => {
  const { old, next, restored, store, first, second } = state(test);
  await fromV2(old, next, old, old);
  await assert.rejects(fromV2(old, next, old, old), { code: 'EEXIST' });
  assert.equal(memory(store(next), first, { action: 'list' }).items.length, 1);
  assert.equal(memory(store(next), second, { action: 'list' }).items.length, 0);
  memory(store(next), second, { action: 'save', scope: 'shared', key: 'new', category: 'test' });
  manage(store(next), first, { action: 'add', recipient: 'partner', text: 'test', afterSeconds: 3600 });
  const accounts = [first, second].map(target => ({ ...JSON.parse(readFileSync(join(next, `${target.agent}.local.json`))),
    async request(method, body) {
      if (method === 'sendmessage') return { ret: 0 };
      assert.equal(body.get_updates_buf, 'old');
      return { ret: 0, get_updates_buf: 'new', msgs: [{ from_user_id: target.to, context_token: 'new-context',
        message_id: '10', message_type: 1, item_list: [{ type: 1, text_item: { text: 'hello' } }] }] };
    } }));
  const runtime = openRuntime({ accounts, path: join(next, 'sessions.sqlite'), onTurn: async () => 'ok' });
  await runtime.clients.get(first.accountId).poll();
  runtime.close();
  await backToV2(next, restored, old);
  assert.equal(memory(store(restored), first, { action: 'list' }).items.length, 2);
  assert.equal(memory(store(old), first, { action: 'list' }).items.length, 1);
  assert.equal(manage(store(restored), second, { action: 'list' }).length, 1);
  const read = (directory, target, suffix) => JSON.parse(readFileSync(join(directory, `openclaw-weixin/accounts/${target.accountId}.${suffix}.json`)));
  assert.equal(read(restored, first, 'sync').get_updates_buf, 'new');
  assert.equal(read(restored, first, 'context-tokens')[first.to], 'new-context');
  assert.equal(read(restored, second, 'sync').get_updates_buf, 'old');
  assert.equal(read(old, first, 'sync').get_updates_buf, 'old');
});

test('V3 handoff refuses imminent reminders', async test => {
  const { old, next, store, first } = state(test);
  manage(store(old), first, { action: 'add', text: 'test', afterSeconds: 60 });
  await assert.rejects(fromV2(old, next, old, old), /Reminder busy/);
});
