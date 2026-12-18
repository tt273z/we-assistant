import { createHash } from 'node:crypto';
import { channel } from './config.mjs';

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
