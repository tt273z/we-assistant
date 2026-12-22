import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.WE_ASSISTANT_SETTINGS = fileURLToPath(new URL('../config.example.json', import.meta.url));
const { createService } = await import('../src/service.mjs');
const count = Number(process.argv[2] ?? 1000);
assert.ok(Number.isSafeInteger(count) && count >= 2 && count % 2 === 0);
const controller = new AbortController();
const times = [];
const pollStarts = new Map();
const accounts = ['tt', 'partner'].map(agent => ({ agent, accountId: `test-${agent}`, peer: agent, token: `mock-${agent}` }));

function sample(count) {
  const memory = process.memoryUsage();
  console.log(JSON.stringify({ count, rssMiB: +(memory.rss / 1048576).toFixed(1),
    heapMiB: +(memory.heapUsed / 1048576).toFixed(1), peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1) }));
}

sample(0);
const server = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const [, peer, action] = request.url.split('/');
  response.setHeader('Content-Type', 'application/json');
  if (action === 'getupdates') {
    if (Number(body.get_updates_buf) >= count / 2) return response.end('{"ret":0}');
    pollStarts.set(peer, performance.now());
    const id = String(Number(body.get_updates_buf) + 1);
    response.end(JSON.stringify({ ret: 0, get_updates_buf: id, msgs: [{
      from_user_id: peer, message_id: id, message_type: 1, message_state: 2, context_token: `mock-${peer}`,
      item_list: [{ type: 1, text_item: { text: `模拟消息${id}`.repeat(10) } }]
    }] }));
  } else if (action === 'responses' && body.tools.length === 3 && body.input.length <= 10) {
    response.end(JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: '模拟回答'.repeat(30) }] }] }));
  } else if (action === 'sendmessage' && body.msg.to_user_id === peer && body.msg.context_token === `mock-${peer}`) {
    response.end('{"ret":0}');
  } else if (action === 'getconfig') {
    response.end('{"ret":0,"typing_ticket":"test-ticket"}');
  } else if (action === 'notifystart' || action === 'notifystop' || action === 'sendtyping') {
    response.end('{"ret":0}');
  } else {
    response.end('{"ret":1}');
  }
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const http = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const peer = accounts.find(account => `Bearer ${account.token}` === options.headers.Authorization)?.peer ?? 'model';
  const action = new URL(url).pathname.split('/').at(-1);
  const response = await http(`${base}/${peer}/${action}`, options);
  if (action === 'sendmessage') times.push(performance.now() - pollStarts.get(peer));
  return response;
};

const directory = mkdtempSync(join(tmpdir(), 'we-v3-bench-'));
let port;
let completed = 0;
let failed = false;
const watchdog = setTimeout(() => controller.abort(), 60_000);
try {
  const service = createService({ directory, accounts, baseUrl: 'https://relay.example.org/v1', key: 'mock',
    report(entry) {
      if (entry.event === 'listening') port = entry.port;
      else if (entry.event === 'reply') {
        completed++;
        if ([2, 100, 500, count].includes(completed)) sample(completed);
      } else if (entry.event !== 'model' && entry.event !== 'typing') {
        failed = true;
        controller.abort();
      }
    }
  });
  const run = service.serve(0, controller.signal);
  try {
    while (completed < count && !controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(failed, false);
    assert.equal(times.length, count);
    const health = await http(`http://127.0.0.1:${port}/readyz`);
    assert.deepEqual(await health.json(), { ready: true, running: 2, expected: 2 });
  } finally {
    controller.abort();
    await run;
    service.close();
  }
  times.sort((left, right) => left - right);
  console.log(JSON.stringify({ simulated: true, p50ms: +times[count / 2 - 1].toFixed(1), p95ms: +times[Math.ceil(count * 0.95) - 1].toFixed(1) }));
} finally {
  clearTimeout(watchdog);
  globalThis.fetch = http;
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
