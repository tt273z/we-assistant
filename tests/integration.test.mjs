import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fixture } from './fixtures.mjs';
import { createResponses, createWeixin, login } from '../src/transport.mjs';
const { createService } = await import('../src/service.mjs');
const { manage } = await import('../src/modules/reminder/repository.mjs');
const { memory } = await import('../src/modules/memory/repository.mjs');

const completed = output => ({ status: 'completed', output });
const answer = text => completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]);
function tool(name, params, id = 'call-1') {
  return completed([{ type: 'function_call', name, arguments: JSON.stringify(params), call_id: id }]);
}

function scenario(test) {
  const { path, first, second } = fixture(test);
  const directory = dirname(path);
  const accounts = [first, second].map(target => ({ agent: target.agent, accountId: target.accountId, peer: target.to,
    token: `test-${target.agent}`, initialCursor: 'before', initialToken: `context-${target.agent}` }));
  const logs = [], calls = [], outputs = [], sent = [], updates = [], web = [], typing = [];
  test.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    if (String(url) === 'https://relay.example.com/v1/responses') {
      if (body.tool_choice === 'required') {
        web.push(body);
        return Response.json(completed([{ type: 'web_search_call', status: 'completed', action: { sources: [{ url: 'https://example.org/' }] } },
          { type: 'message', content: [{ type: 'output_text', text: 'published data' }] }]));
      }
      calls.push({ body, options });
      if (!outputs.length) throw new Error('No further model responses');
      return Response.json(outputs.shift());
    }
    if (url.endsWith('/getupdates')) return Response.json(updates.shift());
    if (url.endsWith('/getconfig')) return Response.json({ ret: 0, typing_ticket: `ticket-${body.ilink_user_id}` });
    if (url.endsWith('/sendtyping')) {
      typing.push({ body, options });
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/sendmessage')) {
      sent.push({ body, options, url });
      return Response.json({ ret: 0 });
    }
    throw new Error('Unexpected request');
  });
  const service = createService({ directory, accounts, baseUrl: 'https://relay.example.com/v1/', key: 'test-model-key',
    report: event => logs.push(event) });
  test.after(() => service.close());
  async function receive(target, id, text) {
    updates.push({ ret: 0, get_updates_buf: `after-${id}`, msgs: [{ message_type: 1, message_id: id,
      from_user_id: target.to, context_token: `context-${target.agent}`, item_list: [{ type: 1, text_item: { text } }] }] });
    return service.poll(target.accountId);
  }
  return { first, second, store: join(directory, 'weixin-reminders.sqlite'), calls, outputs, logs, receive, sent, web, service, typing };
}

test('V3 typing starts and stops for the bound sender, not a duplicate', async test => {
  const { first, second, receive, outputs, typing, logs } = scenario(test);
  for (const target of [first, second]) {
    outputs.push(answer('ok'));
    await receive(target, '1', 'hello');
    await receive(target, '1', 'hello');
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(typing.map(({ body }) => [body.ilink_user_id, body.typing_ticket, body.status]),
    [first, second].flatMap(target => [1, 2].map(status => [target.to, `ticket-${target.to}`, status])));
  assert.doesNotMatch(JSON.stringify(logs), /ticket-|context-/);
});

test('V3 completes only an exact shared active movie without calling the model', async test => {
  const { first, second, receive, sent, outputs, store, calls } = scenario(test);
  const item = { action: 'save', category: '电影', key: '星际穿越' };
  memory(store, first, item);
  memory(store, second, { ...item, scope: 'shared' });
  memory(store, second, { ...item, scope: 'shared', key: '星际穿越 2' });
  for (const text of ['看完了《星际》', '《星际穿越》看完了吗？', '《星际穿越》看完了，告诉她', '还没看完《星际穿越》', '我跟丙已看完星际穿越']) {
    outputs.push(answer('模拟回答'));
    await receive(first, text, text);
  }
  assert.equal(memory(store, first, { action: 'list', status: 'completed' }).items.length, 0);
  await receive(first, 'movie', '我跟乙已看完星际穿越');
  assert.equal(calls.length, 5);
  assert.equal(sent.at(-1).body.msg.item_list[0].text_item.text, '已将《星际穿越》标记为已看。');
  const original = memory(store, second, { action: 'list', status: 'completed' }).items[0];
  await receive(second, 'again', '我们看完了《星际穿越》。');
  assert.equal(calls.length, 5);
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /已在共同片单/);
  assert.deepEqual(memory(store, second, { action: 'list', status: 'completed' }).items[0], original);
  assert.deepEqual(memory(store, first, { action: 'list', status: 'completed' }).items.map(row => row.scope), ['shared']);
  assert.equal(memory(store, second, { action: 'list', status: 'active' }).items[0].key, '星际穿越 2');
});

test('V3 direct relay avoids GPT, preserves signature and cannot be replayed', async test => {
  const { first, second, receive, sent, calls } = scenario(test);
  assert.deepEqual(await receive(first, '1', '传话：到家了'), ['sent']);
  assert.deepEqual(await receive(first, '1', '传话：到家了'), ['duplicate']);
  assert.equal(calls.length, 0);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, 'https://ilinkai.weixin.qq.com/ilink/bot/sendmessage');
  assert.equal(sent[0].options.headers.Authorization, 'Bearer test-partner');
  assert.equal(sent[0].body.msg.to_user_id, second.to);
  assert.equal(sent[0].body.msg.item_list[0].text_item.text, '甲说：到家了');
  assert.equal(sent[1].body.msg.to_user_id, first.to);
});

test('V3 explicit watchlist commands need no model and never overwrite notes, private or completed items', async test => {
  const { first, second, receive, calls, sent, store } = scenario(test);
  const params = { action: 'save', category: '电影', key: '星际穿越' };
  memory(store, first, { ...params, text: 'private-note' });
  const existing = memory(store, second, { ...params, scope: 'shared', text: '周末再看' }).item;
  const add = '把《星际穿越》加入我们的待看片单';
  await receive(first, '1', add);
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /已在/);
  assert.deepEqual(memory(store, first, { action: 'list', scope: 'shared' }).items[0], { ...existing, owner: 'partner' });
  await receive(first, '2', '看看我们的待看片单');
  const reply = sent.at(-1).body.msg.item_list[0].text_item.text;
  assert.match(reply, /星际穿越：周末再看/);
  assert.doesNotMatch(reply, /private-note/);
  const completedItem = memory(store, second, { action: 'complete', id: existing.id }).item;
  await receive(first, '3', add);
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /重新加入/);
  assert.deepEqual(memory(store, second, { action: 'list', scope: 'shared' }).items[0], completedItem);
  await receive(first, '4', '请帮我把《千与千寻》加入共同片单。');
  assert.deepEqual(memory(store, second, { action: 'list', status: 'active' }).items.map(item => item.key), ['千与千寻']);
  assert.equal(calls.length, 0);
  assert.ok(sent.every(item => item.body.msg.to_user_id === first.to));
});

test('V3 does not shortcut ambiguous, multi-item, notification or private requests', async test => {
  const { first, receive, calls, sent, outputs, store } = scenario(test);
  const requests = ['把《秘密》加入我的待看片单', '把《秘密》加入我们的待看片单吗？', '不要把《秘密》加入共同片单',
    '把《秘密》和《星际穿越》加入共同片单', '把《秘密》加入共同片单并告诉她', '看看我们的待看片单，推荐一部'];
  for (const text of requests) {
    outputs.push(answer('模型处理'));
    await receive(first, text, text);
  }
  assert.equal(calls.length, requests.length);
  assert.equal(sent.length, requests.length);
  assert.equal(memory(store, first, { action: 'list' }).items.length, 0);
});

test('V3 single-call movie add and list use actual shared state and refuse to reopen silently', async test => {
  const { first, second, receive, calls, sent, outputs, store } = scenario(test);
  const movie = { scope: 'shared', category: '电影', confirmOnly: true };
  const save = { ...movie, action: 'save', key: '千与千寻' };
  outputs.push(tool('we_memory', save), tool('we_memory', { ...movie, action: 'list', status: 'active' }), tool('we_memory', save));
  await receive(first, '1', '想和她看千与千寻，记在共同片单');
  await receive(second, '2', '列一下待看的电影');
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /千与千寻/);
  const [item] = memory(store, second, { action: 'list' }).items;
  memory(store, second, { action: 'complete', id: item.id });
  await receive(first, '3', '共同片单加千与千寻');
  assert.equal(calls.length, 3);
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /重新加入/);
  assert.equal(memory(store, second, { action: 'list' }).items[0].status, 'completed');
});

test('V3 only shortens a lookup followed by a matching single-item change', async test => {
  const { first, receive, calls, sent, outputs, store } = scenario(test);
  const shared = { scope: 'shared', category: '购物' };
  const { item } = memory(store, first, { ...shared, action: 'save', key: '米' });
  outputs.push(tool('we_memory', { ...shared, action: 'list', key: '米' }),
    tool('we_memory', { action: 'complete', id: item.id, confirmOnly: true }, '2'));
  await receive(first, '1', '米已经买好了');
  assert.equal(calls.length, 2);
  assert.match(sent.at(-1).body.msg.item_list[0].text_item.text, /已完成.*米/);
  assert.equal(memory(store, first, { action: 'list' }).items[0].status, 'completed');
  const { id } = manage(store, first, { action: 'add', text: '跑步', afterSeconds: 600 });
  outputs.push(tool('weixin_reminder', { action: 'list' }), tool('weixin_reminder', { action: 'cancel', id, confirmOnly: true }, '2'));
  await receive(first, '2', '取消跑步提醒');
  assert.equal(calls.length, 4);
  assert.ok(sent.at(-1).body.msg.item_list[0].text_item.text.includes(id));
  assert.deepEqual(manage(store, first, { action: 'list' }), []);
});

test('V3 reads fresh data after a write without repeating a side effect', async test => {
  const { first, receive, calls, sent, outputs } = scenario(test);
  const list = { action: 'list', scope: 'shared', category: '电影', status: 'active' };
  const save = { action: 'save', scope: 'shared', category: '电影', key: '千与千寻', notify: true };
  outputs.push(tool('we_memory', list), tool('we_memory', save, '2'), tool('we_memory', list, '3'),
    tool('we_memory', save, '4'), answer('已完成'));
  await receive(first, '1', '添加、通知并查看清单');
  assert.equal(calls.length, 5);
  assert.equal(JSON.parse(calls[1].body.input.at(-1).output).items.length, 0);
  assert.equal(JSON.parse(calls[3].body.input.at(-1).output).items[0].key, '千与千寻');
  assert.equal(sent.length, 2);
});

test('V3 keeps paginated or filtered movie requests in the model loop', async test => {
  const { first, receive, calls, outputs, store } = scenario(test);
  const shared = { scope: 'shared', category: '电影' };
  for (let index = 0; index < 16; index++) memory(store, first, { ...shared, action: 'save', key: `电影${index}` });
  const list = { ...shared, action: 'list', status: 'active', confirmOnly: true };
  outputs.push(tool('we_memory', list), answer('请继续翻页'), tool('we_memory', { ...list, key: '电影2' }), answer('结果'));
  await receive(first, '1', '看看我们的待看片单');
  await receive(first, '2', '电影2在片单里吗');
  assert.equal(calls.length, 4);
  assert.equal(JSON.parse(calls[1].body.input.at(-1).output).nextOffset, 15);
});

test('V3 uses bound identities, hides private data and sends only requested shared notifications', async test => {
  const { first, second, receive, calls, logs, outputs, store, sent } = scenario(test);
  const item = { action: 'save', category: '电影', key: 'private-title' };
  outputs.push(tool('we_memory', item), answer('已记住'), tool('we_memory', { action: 'list' }), answer('空'),
    tool('we_memory', { ...item, key: 'shared-title', scope: 'shared', notify: true }), answer('已通知'));
  await receive(first, '1', 'private-title');
  await receive(second, '1', 'list');
  assert.equal(memory(store, first, { action: 'list' }).items.length, 1);
  assert.equal(memory(store, second, { action: 'list' }).items.length, 0);
  assert.doesNotMatch(JSON.stringify(calls.slice(2)), /private-title|context-tt|test-tt/);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-model-key');
  assert.deepEqual(calls[0].body.tools.map(entry => entry.name), ['we_memory', 'weixin_reminder', 'we_search']);
  assert.equal(calls[0].body.reasoning.effort, 'medium');
  assert.equal(calls[1].body.input.at(-1).type, 'function_call_output');
  await receive(first, '2', 'shared-title');
  assert.equal(sent[2].body.msg.to_user_id, second.to);
  assert.match(sent[2].body.msg.item_list[0].text_item.text, /shared-title/);
  assert.doesNotMatch(JSON.stringify(logs), /private-title|shared-title|context-|test-model-key/);
});

test('V3 model failure after a reminder does not repeat the write; scheduler delivers exactly once', async test => {
  const { first, second, receive, outputs, store, sent, service } = scenario(test);
  outputs.push(tool('weixin_reminder', { action: 'add', recipient: 'partner', text: '喝水', afterSeconds: 60 }));
  await receive(first, '1', '提醒');
  assert.match(sent[0].body.msg.item_list[0].text_item.text, /核对/);
  assert.deepEqual(await receive(first, '1', '提醒'), ['duplicate']);
  assert.equal(manage(store, first, { action: 'list' }).length, 1);
  const future = Date.now() + 70_000;
  test.mock.method(Date, 'now', () => future);
  await service.tick();
  await service.tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.msg.to_user_id, second.to);
  assert.equal(sent[1].body.msg.item_list[0].text_item.text, '甲提醒：喝水');
});

test('V3 keeps a stable prefix per binding and logs actual cached tokens without logging chat or cache keys', async test => {
  const { first, second, receive, outputs, calls, logs } = scenario(test);
  const time = Date.now();
  const clock = test.mock.method(Date, 'now', () => time);
  outputs.push(answer('ok'), { ...answer('ok'), usage: { input_tokens: 2800, input_tokens_details: { cached_tokens: 2304 },
    output_tokens: 20, output_tokens_details: { reasoning_tokens: 5 } } }, answer('ok'));
  await receive(first, '1', 'private-question');
  clock.mock.mockImplementation(() => time + 60_000);
  await receive(first, '2', 'next');
  await receive(second, '1', 'different-account');
  const [before, after, other] = calls.map(call => call.body);
  assert.equal(before.instructions, after.instructions);
  assert.match(before.prompt_cache_key, /^[a-f0-9]{64}$/);
  assert.equal(before.prompt_cache_key, after.prompt_cache_key);
  assert.notEqual(before.prompt_cache_key, other.prompt_cache_key);
  assert.equal(after.input.at(-2).role, 'developer');
  assert.notEqual(before.input.at(-2).content, after.input.at(-2).content);
  assert.equal(after.input.at(-1).content, 'next');
  assert.equal(after.store, false);
  assert.doesNotMatch(JSON.stringify(other), /private-question/);
  const model = logs.find(entry => entry.cachedTokens === 2304);
  assert.equal(model.reasoningTokens, 5);
  assert.ok(logs.some(entry => entry.event === 'reply' && entry.turnId === model.turnId));
  assert.ok(!JSON.stringify(logs).includes(before.prompt_cache_key));
  assert.doesNotMatch(JSON.stringify(logs), /private-question/);
});

test('V3 confirms a single recurring two-person reminder from persisted data in one call', async test => {
  const { first, second, receive, outputs, sent, calls, store, logs } = scenario(test);
  outputs.push(tool('weixin_reminder', { action: 'add', recipient: 'both', text: '喝水', time: '10:00',
    weekdays: [1, 5], confirmOnly: true }));
  await receive(first, '1', '每周一和周五十点提醒我们喝水');
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 1);
  const reply = sent[0].body.msg.item_list[0].text_item.text;
  const reminders = manage(store, first, { action: 'list' });
  assert.equal(reminders.length, 2);
  for (const row of reminders) {
    assert.ok(reply.includes(row.id));
    assert.ok(reply.includes(row.beijingTime));
  }
  assert.match(reply, /每周一、五 10:00/);
  assert.match(reply, /提醒你：喝水/);
  assert.match(reply, /提醒乙：喝水/);
  assert.equal(manage(store, second, { action: 'list' }).length, 1);
  assert.ok(logs.some(entry => entry.event === 'tool' && entry.direct));
});

test('V3 local receipt distinguishes private and shared memory and never confirms a rejected operation', async test => {
  const { first, second, receive, outputs, sent, calls, store } = scenario(test);
  const params = { action: 'save', category: '电影', key: 'test', confirmOnly: true };
  outputs.push(tool('we_memory', params), tool('we_memory', { ...params, scope: 'shared', notify: true }),
    tool('we_memory', { ...params, key: 'never', scope: 'preference' }), answer('没能保存'));
  await receive(first, '1', 'private');
  assert.match(sent[0].body.msg.item_list[0].text_item.text, /私人记忆/);
  assert.equal(memory(store, second, { action: 'list' }).items.length, 0);
  await receive(first, '2', 'shared');
  assert.equal(sent[1].body.msg.to_user_id, second.to);
  assert.match(sent[2].body.msg.item_list[0].text_item.text, /共同清单.*已通知对方/);
  assert.equal(calls.length, 2);
  await receive(first, '3', 'bad');
  assert.equal(calls.length, 4);
  assert.equal(sent.at(-1).body.msg.item_list[0].text_item.text, '没能保存');
});

test('V3 avoids early confirmation on reads or subsequent steps and limits repeated calls', async test => {
  const { first, receive, outputs, sent, calls } = scenario(test);
  const read = { action: 'list', confirmOnly: true };
  outputs.push(tool('we_memory', read), tool('we_memory', { action: 'save', category: '电影', key: 'test', confirmOnly: true }, '2'),
    answer('多步结果'), tool('we_memory', read), tool('we_memory', read, '2'), answer('查询结果'));
  await receive(first, '1', 'multi');
  assert.equal(calls.length, 3);
  assert.equal(sent[0].body.msg.item_list[0].text_item.text, '多步结果');
  await receive(first, '2', 'repeat');
  assert.equal(calls.at(-1).body.tool_choice, 'none');
  assert.equal(sent.at(-1).body.msg.item_list[0].text_item.text, '查询结果');
});

test('V3 blocks malformed arguments and rejects further actions even if the relay ignores final-only mode', async test => {
  const { first, receive, outputs, store, web, calls } = scenario(test);
  const write = { action: 'save', scope: 'shared', key: 'untrusted', category: '电影' };
  outputs.push(tool('we_memory', { ...write, owner: 'other' }), tool('we_search', { query: '公开资料' }, '2'),
    tool('we_memory', write, '3'));
  await receive(first, '1', '查证');
  assert.equal(web.length, 1);
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1).body.tool_choice, 'none');
  assert.equal(memory(store, first, { action: 'list' }).items.length, 0);
});

test('V3 search goes directly to the cited final answer without a discovery or retry turn', async test => {
  const { first, receive, outputs, sent, calls, web } = scenario(test);
  outputs.push(tool('we_search', { query: '公开资料' }), answer('回答 https://example.org/'));
  await receive(first, '1', '查证');
  assert.equal(web.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.tool_choice, 'none');
  assert.match(calls[1].body.input.at(-1).output, /example.org/);
  assert.match(sent[0].body.msg.item_list[0].text_item.text, /example.org/);
});

test('V3 HTTPS only, trusted login redirects, expired account fails closed', async test => {
  assert.throws(() => createResponses('http://example.com', 'test'));
  assert.throws(() => createWeixin({ baseUrl: 'https://weixin.qq.com.example.org', token: 'test' }));
  const replies = [{ qrcode: 'code', qrcode_img_content: 'display' }, { status: 'confirmed',
    ilink_bot_id: 'test@im.bot', ilink_user_id: 'one', bot_token: 'new-token' }, { errcode: -14 }];
  const fetch = test.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()));
  const binding = await login(value => assert.equal(value, 'display'));
  assert.equal(binding.accountId, 'test-im-bot');
  const request = createWeixin(binding);
  assert.equal((await request('getupdates', {})).errcode, -14);
  await assert.rejects(request('sendmessage', {}), /expired/);
  assert.equal(fetch.mock.callCount(), 3);
  assert.ok(fetch.mock.calls.every(call => call.arguments[1].redirect === 'error'));
});

test('V3 rejects oversized upstream responses before parsing', async test => {
  test.mock.method(globalThis, 'fetch', async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)));
  const respond = createResponses('https://relay.example.com/v1', 'test-key');
  await assert.rejects(respond({}), /too large/);
  test.mock.method(globalThis, 'fetch', async () => new Response('{"ret":0}', {
    headers: { 'content-length': String(3 * 1024 * 1024) }
  }));
  const request = createWeixin({ token: 'test-token', baseUrl: 'https://ilinkai.weixin.qq.com' });
  await assert.rejects(request('getupdates', {}), /too large/);
});
