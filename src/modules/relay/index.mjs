import { names } from '../../core/config.mjs';

const relayPrefix = /^(?:请\s*)?(?:帮我\s*)?(?:(?:转告|告诉|转达给?|传话给|带话给)\s*([^，,：:\s]+)|(?:跟|和|对)\s*([^，,：:\s]+?)\s*说)(?=[，,：:\s]|$)/u;

export function relayCommand(content, sender, quoted = false) {
  const prefix = content.match(/^传话(?=[：:\s]|$)/u) ?? content.match(relayPrefix);
  if (!prefix) return;
  if (!sender.partner) return { error: '未发送，请先检查对方的微信绑定。' };
  const recipient = names[sender.partner.agent];
  const alias = prefix[1] ?? prefix[2];
  if (alias && !recipient.aliases.includes(alias)) return;
  const body = content.slice(prefix[0].length).replace(/^\s*[，,：:]?\s*/u, '');
  if (!body || quoted) return { error: '未发送。请单独发一条「传话：想说的话」，不要引用聊天记录。' };
  if (body.length > 3500) return { error: '这段话太长，未发送。请拆成几条传话。' };
  return { message: `${names[sender.agent].relay}：${body}`, success: `已发给${recipient.label}。`,
    failure: `未确认发送成功，请先和${recipient.label}核对，避免重复发送。` };
}
