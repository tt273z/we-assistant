import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { identify } = await import('../src/core/identity.mjs');
const { memory } = await import('../src/modules/memory/repository.mjs');

test('reject unbound, delegated and mismatched callers', test => {
  const { config, context } = fixture(test);
  for (const patch of [{ agentId: 'main' }, { requesterSenderId: 'other' }, { backgroundRun: {} },
    { sessionKey: context('partner').sessionKey }, { agentAccountId: 'other' }, { messageChannel: 'webchat' }]) {
    assert.equal(identify(config, { ...context('tt'), ...patch }), undefined);
  }
});

test('private records stay private; preferences have one writer', test => {
  const { first, second, path } = fixture(test);
  const item = { action: 'save', category: '饮食', key: '辣度', text: '微辣' };
  const secret = memory(path, first, item).item;
  assert.deepEqual(memory(path, second, { action: 'list' }).items, []);
  assert.throws(() => memory(path, second, { action: 'list', owner: first.owner }));
  const pref = memory(path, first, { ...item, scope: 'preference' }).item;
  assert.deepEqual(memory(path, second, { action: 'search', query: '辣' }).items.map(row => row.id), [pref.id]);
  for (const action of ['update', 'delete', 'complete', 'reopen']) {
    for (const id of [secret.id, pref.id]) assert.throws(() => memory(path, second, { action, id, text: 'x' }));
  }
  assert.throws(() => memory(path, first, { ...item, scope: 'preference', category: '工资' }));
  assert.throws(() => memory(path, first, { ...item, notify: true }));
});
