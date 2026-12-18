import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { memory } = await import('../src/modules/memory/repository.mjs');

test('both people can update one movie and filter by Shanghai completion month', test => {
  const { first, second, path } = fixture(test);
  const run = (user, params) => memory(path, user, params, Date.parse('2026-12-31T16:10Z'));
  const movie = { action: 'save', scope: 'shared', category: '电影', key: '星际穿越' };
  const { id } = run(first, movie).item;
  assert.equal(run(second, { ...movie, key: '《星际穿越》' }).item.id, id);
  run(second, { action: 'complete', id });
  assert.equal(run(first, { action: 'list', status: 'active' }).items.length, 0);
  assert.equal(run(first, { action: 'list', completedMonth: '2027-01' }).items[0].id, id);
  assert.equal(run({ ...first, partner: { owner: 'changed' } }, { action: 'list' }).items.length, 0);
  run(first, { action: 'reopen', id });
  assert.equal(run(second, { action: 'delete', id }).item.id, id);
  assert.equal(run(first, { action: 'list' }).items.length, 0);
});
