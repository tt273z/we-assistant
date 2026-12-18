import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const channel = 'openclaw-weixin';
export const databasePath = join(process.env.OPENCLAW_STATE_DIR || join(homedir(), '.openclaw'), 'weixin-reminders.sqlite');
export const names = JSON.parse(readFileSync(new URL('./settings.local.json', import.meta.url), 'utf8'));

export function route(config, agent) {
  if (!['tt', 'partner'].includes(agent)) return;
  const target = config.cron?.agents?.[agent]?.delivery;
  if (target?.channel !== channel || !target.accountId || !target.to) return;
  const matches = config.bindings.filter(row => row.match.channel === channel && row.match.accountId === target.accountId);
  if (matches.length !== 1 || matches[0].agentId !== agent) return;
  const owner = createHash('sha256').update(JSON.stringify([agent, target.accountId, target.to])).digest('hex');
  return { ...target, agent, owner };
}

export function counterpart(config, target) {
  const other = route(config, target.agent === 'tt' ? 'partner' : 'tt');
  if (other && other.accountId !== target.accountId && other.to !== target.to) return other;
}

export function identify(config, context) {
  const target = route(config, context.agentId);
  if (!target || context.backgroundRun) return;
  const key = `agent:${target.agent}:${channel}:${target.accountId}:direct:${target.to}`.toLowerCase();
  if (context.sessionKey?.toLowerCase() !== key) return;
  if (context.messageChannel && context.messageChannel !== channel) return;
  if (context.agentAccountId && context.agentAccountId !== target.accountId) return;
  if (context.requesterSenderId && context.requesterSenderId !== target.to) return;
  return { ...target, partner: counterpart(config, target) };
}

export async function sendText(api, config, target, text) {
  const adapter = await api.runtime.channel.outbound.loadAdapter(channel);
  const result = await adapter?.sendText?.({ cfg: config, accountId: target.accountId, to: target.to, text });
  return result?.messageId;
}

export function registerBoundTool(api, definition, run) {
  api.registerTool(context => ({
    ...definition,
    async execute(_callId, params, signal) {
      const config = context.getRuntimeConfig?.() ?? context.config ?? api.config;
      const target = identify(config, context);
      if (!target) throw new Error('仅支持已绑定的本人微信私聊。');
      context.assertInvocationCurrent?.();
      const details = await run({ api, config, target, params, signal });
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    }
  }), { name: definition.name, optional: true });
}
