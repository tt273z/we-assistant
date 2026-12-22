import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { search: runSearch, searchResult } = await import('../src/modules/search/index.mjs');

function setup(test, fetch) {
  const { routes } = fixture(test);
  const requests = test.mock.method(globalThis, 'fetch', fetch);
  const searches = new Map();
  function search(agent, runId, query, signal) {
    return runSearch({ baseUrl: 'https://relay.example.org/v1', key: 'test-only', target: routes.get(agent),
      params: { query }, runId, signal }, searches);
  }
  return { search, requests };
}

function success() {
  return Response.json({ status: 'completed', output: [
    { type: 'web_search_call', status: 'completed', action: { sources: [{ url: 'https://example.org' }] } },
    { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }
  ] });
}

test('requires a completed search and at least one safe citation', () => {
  const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }] };
  assert.throws(() => searchResult(response));
  const sources = [{ url: 'file:///private' }, { url: 'https://user:pass@example.org' }];
  response.output.push({ type: 'web_search_call', status: 'completed', action: { sources } });
  assert.throws(() => searchResult(response));
  sources.push({ url: 'https://example.org' }, { url: 'https://example.org/' });
  assert.deepEqual(searchResult(response).sources, [{ url: 'https://example.org/', title: 'example.org' }]);
});

test('parallel or repeated calls share one lookup per owner and run, not across turns', async test => {
  const { search, requests } = setup(test, success);
  const first = search('tt', 'turn-1', '北京天气');
  await assert.rejects(search('tt', 'turn-1', '上海天气'), /不再重试/);
  assert.equal((await first).answer, 'Answer');
  await assert.rejects(search('tt', 'turn-1', '北京天气'), /不再重试/);
  assert.equal(requests.mock.callCount(), 1);
  const body = JSON.parse(requests.mock.calls[0].arguments[1].body);
  assert.equal(body.max_output_tokens, 900);
  assert.equal(body.tool_choice, 'required');
  await search('partner', 'turn-1', '上海天气');
  await search('tt', 'turn-2', '上海天气');
  assert.equal(requests.mock.callCount(), 3);
});

test('deadline includes the response body and a timeout cannot trigger another lookup', async test => {
  const timer = new AbortController();
  const deadline = test.mock.method(AbortSignal, 'timeout', () => timer.signal);
  const { search, requests } = setup(test, (_url, { signal }) => ({
    ok: true,
    async json() {
      timer.abort();
      signal.throwIfAborted();
    }
  }));
  await assert.rejects(search('tt', 'slow', '天气', new AbortController().signal), /超时/);
  assert.equal(deadline.mock.calls[0].arguments[0], 35_000);
  await assert.rejects(search('tt', 'slow', '换关键词'), /不再重试/);
  assert.equal(requests.mock.callCount(), 1);
});

test('validation and pre-cancellation do not consume a lookup; upstream failures do', async test => {
  const { search, requests } = setup(test, () => new Response(null, { status: 503 }));
  await assert.rejects(search('tt', 'same', 'Bearer secret'), /凭证/);
  await assert.rejects(search('tt', 'same', '天气', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests.mock.callCount(), 0);
  await assert.rejects(search('tt', 'same', '天气'), /HTTP 503/);
  await assert.rejects(search('tt', 'same', '天气'), /不再重试/);
  assert.equal(requests.mock.callCount(), 1);
});

test('search rejects queries with credentials or personal identifiers', async test => {
  const { search, requests } = setup(test, success);
  for (const query of ['我的邮箱 a@b.com', '手机13800138000', '身份证110101199001011234', '卡号 6222021234567890123', 'x'.repeat(401)]) {
    await assert.rejects(search('tt', 'private', query), /凭证或隐私/);
  }
  assert.equal(requests.mock.callCount(), 0);
});

test('search rejects oversized upstream responses', async test => {
  const { search } = setup(test, () => Response.json({ status: 'completed', output: [
    { type: 'web_search_call', status: 'completed', action: { sources: [{ url: 'https://example.org' }] } },
    { type: 'message', content: [{ type: 'output_text', text: 'x'.repeat(2 * 1024 * 1024 + 1) }] }] }));
  await assert.rejects(search('tt', 'big', '天气'), /过大/);
});
