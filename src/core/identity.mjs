import { createHash } from 'node:crypto';

export function routing(accounts) {
  const bindings = new Map();
  const accountIds = new Set();
  const peers = new Set();
  for (const { agent, accountId, peer } of accounts) {
    if (!['tt', 'partner'].includes(agent) || bindings.has(agent) || !accountId?.trim() || !peer?.trim() ||
        accountId.trim() !== accountId || peer.trim() !== peer ||
        accountIds.has(accountId) || peers.has(peer)) throw new Error('Invalid or ambiguous binding');
    accountIds.add(accountId);
    peers.add(peer);
    const owner = createHash('sha256').update(JSON.stringify([agent, accountId, peer])).digest('hex');
    bindings.set(agent, { agent, accountId, to: peer, owner });
  }
  if (!bindings.size) throw new Error('No bound accounts');
  const routes = new Map();
  for (const [agent, target] of bindings) {
    routes.set(agent, { ...target, partner: bindings.get(agent === 'tt' ? 'partner' : 'tt') });
  }
  return routes;
}
