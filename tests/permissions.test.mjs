import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
import { routing } from '../src/core/identity.mjs';
import { createHash } from 'node:crypto';
const { memory } = await import('../src/modules/memory/repository.mjs');

test('V3 preserves existing owner keys and rejects unbound or ambiguous identities', test => {
  const { accounts, first } = fixture(test);
  assert.equal(first.owner, createHash('sha256').update('["tt","account-a","user-a"]').digest('hex'));
  assert.equal(routing([accounts[0]]).get('tt').partner, undefined);
  for (const patch of [{ agent: 'main' }, { agent: 'partner' }, { peer: 'user-b' }, { accountId: 'account-b' },
    { peer: '' }, { accountId: ' account-a' }]) {
    assert.throws(() => routing([{ ...accounts[0], ...patch }, accounts[1]]), /binding/);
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
