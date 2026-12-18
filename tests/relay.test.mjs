import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { registerRelay } = await import('../src/modules/relay/index.mjs');

test('relay validates identity and deduplicates per sender without contacting Weixin', async test => {
  const { config, context } = fixture(test);
  const sent = [];
  let hook;
  const sendText = async ({ accountId, text }) => ({ messageId: sent.push([accountId, text]) });
  registerRelay({ on(name, handler) { hook = handler; }, runtime: {
    config: { current: () => config }, channel: { outbound: { loadAdapter: async () => ({ sendText }) } }
  } });
  const event = { channel: 'openclaw-weixin', content: '传话：你好', messageId: 'same-id' };
  await hook({ ...event, isGroup: true }, context('tt'));
  await hook(event, { ...context('tt'), senderId: 'other' });
  await hook({ ...event, content: '如何告诉乙，明天见' }, context('tt'));
  assert.equal(sent.length, 0);
  await hook({ ...event, content: '帮我跟乙说：你好' }, context('tt'));
  await hook(event, context('tt'));
  await hook(event, context('partner'));
  assert.deepEqual(sent, [['account-b', '甲说：你好'], ['account-a', '乙说：你好']]);
});
