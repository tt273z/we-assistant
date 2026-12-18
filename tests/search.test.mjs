import { test } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures.mjs';
const { searchResult } = await import('../src/modules/search/index.mjs');

test('requires a completed search and at least one safe citation', () => {
  const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }] };
  assert.throws(() => searchResult(response));
  const sources = [{ url: 'file:///private' }, { url: 'https://user:pass@example.org' }];
  response.output.push({ type: 'web_search_call', status: 'completed', action: { sources } });
  assert.throws(() => searchResult(response));
  sources.push({ url: 'https://example.org' }, { url: 'https://example.org/' });
  assert.deepEqual(searchResult(response).sources, [{ url: 'https://example.org/', title: 'example.org' }]);
});
