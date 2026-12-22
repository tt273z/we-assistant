import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerText, openRuntime, parseUpdates } from '../src/runtime.mjs';
import { createTyping } from '../src/weixin/typing.mjs';

test('V3 typing refreshes, cancels, and isolates ticket failures from subsequent turns', async test => {
  test.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let tickets = 0;
  const typing = createTyping('user', async (action, body) => {
    if (action === 'getconfig') return { ret: 0, typing_ticket: `ticket-${++tickets}` };
    calls.push([body.typing_ticket, body.status]);
    if (calls.length === 4) throw new Error('expired');
    return { ret: 0 };
  }, () => {});
  const stop = typing.start('first');
  await typing.drain();
  test.mock.timers.tick(5000);
  await typing.drain();
  stop();
  stop();
  await typing.drain();
  test.mock.timers.tick(10_000);
  assert.deepEqual(calls, [['ticket-1', 1], ['ticket-1', 1], ['ticket-1', 2]]);
  const second = typing.start('second');
  await typing.drain();
  second();
  const third = typing.start('third');
  await typing.drain();
  third();
  await typing.drain();
  assert.deepEqual(calls.slice(3), [['ticket-1', 1], ['ticket-1', 2], ['ticket-2', 1], ['ticket-2', 2]]);
});

test('V3 does not hold up a reply or show a late indicator when getconfig hangs', async () => {
  const pending = Promise.withResolvers();
  const events = [];
  const typing = createTyping('one', async method => {
    events.push(method);
    return pending.promise;
  }, () => {});
  const runtime = openRuntime({ path: ':memory:', onTurn: async () => 'reply', accounts: [{
    peer: 'one', accountId: 'a', typing, async request(method) {
      events.push(method);
      return method === 'getupdates' ? { ret: 0, msgs: [incoming('one', '1', 'hello')] } : { ret: 0 };
    }
  }] });
  try {
    assert.deepEqual(await runtime.clients.get('a').poll(), ['sent']);
    pending.resolve({ typing_ticket: 'late' });
    await typing.drain();
    assert.deepEqual(events, ['getupdates', 'getconfig', 'sendmessage']);
  } finally { runtime.close(); }
});

function incoming(peer, id, text) {
  return { from_user_id: peer, message_id: id, context_token: `context-${peer}-${id}`,
    message_type: 1, message_state: 2, item_list: [{ type: 1, text_item: { text } }] };
}

function setup(test) {
  const directory = mkdtempSync(join(tmpdir(), 'we-v3-'));
  const requests = [];
  const model = test.mock.fn(async ({ input }) => ({ status: 'completed', output: [{
    role: 'assistant', type: 'message', content: [{ type: 'output_text', text: `reply:${input.at(-1).content}` }]
  }] }));
  const accounts = ['one', 'two'].map(peer => ({
    peer, accountId: `account-${peer}`, updates: [],
    async request(method, body) {
      requests.push({ peer, method, body });
      if (method === 'getupdates') return this.updates.shift();
      return { ret: 0 };
    }
  }));
  let runtime;
  function start() {
    runtime?.close();
    runtime = openRuntime({ path: join(directory, 'test.sqlite'), onTurn: async ({ input }) => answerText(await model({ input })),
      accounts: accounts.map(account => ({ ...account, request: account.request.bind(account) })) });
    return [...runtime.clients.values()];
  }
  test.after(() => { runtime?.close(); rmSync(directory, { recursive: true, force: true }); });
  return { start, accounts, requests, model };
}

test('V3 preserves adjacent uint64 IDs and rejects ambiguous bindings', () => {
  const raw = '[{"message_id":18446744073709551614},{"message_id":18446744073709551615}]';
  assert.deepEqual(parseUpdates(raw).map(msg => msg.message_id), ['18446744073709551614', '18446744073709551615']);
  const account = { accountId: 'one', peer: 'peer', request() {} };
  assert.throws(() => openRuntime({ accounts: [account, { ...account, accountId: 'two' }], onTurn() {} }), /binding/);
});

test('V3 isolates both directions, history, notifications and replay across restarts', async test => {
  const { start, accounts, requests, model } = setup(test);
  const clients = start();
  await assert.rejects(clients[0].notify('before contact'), /Missing context/);
  for (const { updates, peer } of accounts) {
    updates.push({ ret: 0, msgs: [incoming(peer, '1', peer)], get_updates_buf: `cursor-${peer}` });
    updates.push({ ret: 0, msgs: [incoming(peer, '1', peer), incoming(peer, '2', 'next')] });
  }
  await Promise.all(clients.map(client => client.poll()));
  const restarted = start();
  await Promise.all(restarted.map(async (client, index) => {
    const peer = accounts[index].peer;
    await client.notify(`notification-${peer}`);
    assert.deepEqual(await client.poll(), ['duplicate', 'sent']);
  }));
  for (const { peer } of accounts) {
    const calls = requests.filter(call => call.peer === peer);
    assert.deepEqual(calls.filter(call => call.method === 'getupdates').map(call => call.body.get_updates_buf), ['', `cursor-${peer}`]);
    const sent = calls.filter(call => call.method === 'sendmessage').map(call => call.body.msg);
    assert.deepEqual(sent.map(msg => msg.to_user_id), [peer, peer, peer]);
    assert.deepEqual(sent.map(msg => msg.context_token), [`context-${peer}-1`, `context-${peer}-1`, `context-${peer}-2`]);
    assert.ok(model.mock.calls.some(call => {
      const input = call.arguments[0].input;
      return input.length === 3 && input[0].content === peer && input[1].content === `reply:${peer}`;
    }));
  }
  assert.equal(model.mock.callCount(), 4);
});

test('V3 filters untrusted and unsupported inbound messages before the model', async test => {
  const { start, accounts, model } = setup(test);
  const valid = incoming('one', '1', 'hello');
  const patches = [{ from_user_id: 'two' }, { group_id: 'group' }, { message_type: 2 }, { message_state: 1 },
    { context_token: '' }, { message_id: undefined }, { item_list: [{ type: 2 }] },
    { item_list: [{ ...valid.item_list[0], ref_msg: {} }] }];
  accounts[0].updates.push({ ret: 0, msgs: patches.map(patch => ({ ...valid, ...patch })) }, { errcode: -14 });
  const [client] = start();
  assert.deepEqual(await client.poll(), patches.map(() => 'ignored'));
  await assert.rejects(client.poll(), /expired/);
  assert.equal(model.mock.callCount(), 0);
});

test('V3 never resends an uncertain delivery after a restart', async test => {
  const { start, accounts, model } = setup(test);
  let sends = 0;
  accounts[0].request = async method => {
    if (method === 'getupdates') return { ret: 0, msgs: [incoming('one', '7', 'hello')] };
    sends++;
    throw new Error('lost acknowledgement');
  };
  assert.deepEqual(await start()[0].poll(), ['uncertain']);
  assert.deepEqual(await start()[0].poll(), ['uncertain']);
  assert.equal(model.mock.callCount(), 1);
  assert.equal(sends, 1);
});

test('V3 retries a failed model turn without advancing its cursor or duplicating prior replies', async test => {
  const { start, accounts, model, requests } = setup(test);
  const batch = { ret: 0, get_updates_buf: 'new', msgs: [incoming('one', '1', 'hello'), incoming('one', '2', 'next')] };
  accounts[0].updates.push(batch, batch, { ret: 0 });
  model.mock.mockImplementationOnce(async () => ({ status: 'incomplete' }), 1);
  const [client] = start();
  const pending = client.poll();
  await assert.rejects(client.poll(), /already polling/);
  await assert.rejects(pending, /Incomplete/);
  assert.deepEqual(await client.poll(), ['duplicate', 'sent']);
  await client.poll();
  assert.deepEqual(requests.filter(call => call.method === 'getupdates').map(call => call.body.get_updates_buf), ['', '', 'new']);
});

test('V3 limits model input to four completed turns and excludes adapter metadata', async test => {
  const { start, accounts, model } = setup(test);
  const msgs = Array.from({ length: 8 }, (_, index) => incoming('one', String(index), `hello${index}`));
  accounts[0].updates.push({ ret: 0, msgs });
  await start()[0].poll();
  const body = model.mock.calls.at(-1).arguments[0];
  assert.equal(body.input.length, 9);
  assert.equal(body.input[0].content, 'hello3');
  assert.equal(body.input.at(-1).content, 'hello7');
  assert.doesNotMatch(JSON.stringify(body), /context-|account-|hello2/);
});

test('V3 reports activity while a batch is being handled', async () => {
  let beats = 0;
  let messages = 0;
  const runtime = openRuntime({ path: ':memory:', onTurn: async () => 'ok', accounts: [{
    peer: 'one', accountId: 'a', heartbeat: () => beats++,
    async request(method) {
      if (method === 'getupdates') return { ret: 0, msgs: [incoming('one', String(++messages), 'hi')] };
      return { ret: 0 };
    }
  }] });
  try {
    assert.deepEqual(await runtime.clients.get('a').poll(), ['sent']);
    assert.ok(beats >= 2);
  } finally { runtime.close(); }
});
