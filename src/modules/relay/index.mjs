import { channel, names } from '../../core/config.mjs';
import { identify, route } from '../../core/identity.mjs';
import { sendText } from '../../core/weixin.mjs';

const relayPrefix = /^(?:请\s*)?(?:帮我\s*)?(?:(?:转告|告诉|转达给?|传话给|带话给)\s*([^，,：:\s]+)|(?:跟|和|对)\s*([^，,：:\s]+?)\s*说)(?=[，,：:\s]|$)/u;

export function registerRelay(api) {
  const recent = new Map();
  api.on('before_dispatch', async (event, context) => {
    if (event.channel !== channel || event.isGroup || !context.accountId) return;
    const content = event.content?.trim() ?? '';
    const prefix = content.match(/^传话(?=[：:\s]|$)/u) ?? content.match(relayPrefix);
    if (!prefix) return;
    const config = api.runtime.config.current();
    const agentId = Object.keys(names).find(agent => route(config, agent)?.accountId === context.accountId);
    if (!agentId) return;
    const sender = identify(config, {
      agentId, sessionKey: context.sessionKey, messageChannel: event.channel,
      agentAccountId: context.accountId, requesterSenderId: context.senderId ?? event.senderId ?? context.conversationId
    });
    if (!sender || context.conversationId !== sender.to) return;
    if (!sender.partner) return { handled: true, text: '未发送，请先检查对方的微信绑定。' };
    const recipient = names[sender.partner.agent];
    const alias = prefix[1] ?? prefix[2];
    if (alias && !recipient.aliases.includes(alias)) return;
    const body = content.slice(prefix[0].length).replace(/^\s*[，,：:]?\s*/u, '');
    if (!body || event.replyToId || event.replyToIdFull || event.replyToBody || event.replyToIsQuote) {
      return { handled: true, text: '未发送。请单独发一条「传话：想说的话」，不要引用聊天记录。' };
    }
    if (body.length > 3500) return { handled: true, text: '这段话太长，未发送。请拆成几条传话。' };
    const messageId = event.messageId ?? context.messageId;
    const deliveryKey = messageId && `${sender.owner}:${messageId}`;
    const now = Date.now();
    for (const [id, expires] of recent) if (expires <= now) recent.delete(id);
    if (deliveryKey && recent.has(deliveryKey)) return { handled: true };
    if (deliveryKey) recent.set(deliveryKey, now + 600000);
    try {
      const sent = await sendText(api, config, sender.partner, `${names[sender.agent].relay}：${body}`);
      if (sent) return { handled: true, text: `已发给${recipient.label}。` };
    } catch {
      api.logger.warn('weixin-reminders: relay send unconfirmed');
    }
    return { handled: true, text: `未确认发送成功，请先和${recipient.label}核对，避免重复发送。` };
  }, { timeoutMs: 25000 });
}
