import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.WE_ASSISTANT_SETTINGS = fileURLToPath(new URL('../config.example.json', import.meta.url));
process.env.OPENCLAW_RELAY_KEY = '';
const { identify } = await import('../src/core/identity.mjs');

export function fixture(test) {
  const location = mkdtempSync(join(tmpdir(), 'we-assistant-ci-'));
  test.after(() => rmSync(location, { recursive: true, force: true }));
  const config = JSON.parse(readFileSync(new URL('../deploy/openclaw.example.json', import.meta.url)));
  function context(agentId) {
    const { accountId, channel, to } = config.cron.agents[agentId].delivery;
    return { agentId, accountId, messageChannel: channel, conversationId: to, requesterSenderId: to,
      sessionKey: `agent:${agentId}:${channel}:${accountId}:direct:${to}` };
  }
  return { config, context, path: join(location, 'test.sqlite'),
    first: identify(config, context('tt')), second: identify(config, context('partner')) };
}
