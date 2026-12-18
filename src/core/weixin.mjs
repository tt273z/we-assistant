import { channel } from './config.mjs';

export async function sendText(api, config, target, text) {
  const adapter = await api.runtime.channel.outbound.loadAdapter(channel);
  const result = await adapter?.sendText?.({ cfg: config, accountId: target.accountId, to: target.to, text });
  return result?.messageId;
}
