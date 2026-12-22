import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { relayCommand } = await import('../src/modules/relay/index.mjs');

test('relay matches only bound aliases and rejects quotes and missing partners', test => {
  const { first, second } = fixture(test);
  assert.equal(relayCommand('帮我跟乙说：你好', first).message, '甲说：你好');
  assert.equal(relayCommand('传话：你好', second).message, '乙说：你好');
  assert.equal(relayCommand('如何告诉乙，明天见', first), undefined);
  assert.equal(relayCommand('告诉第三人，明天见', first), undefined);
  assert.ok(relayCommand('传话：你好', first, true).error);
  assert.ok(relayCommand('传话：你好', { ...first, partner: undefined }).error);
});
