import { databasePath } from '../../core/config.mjs';
import { registerBoundTool } from '../../core/permissions.mjs';
import { manage } from './repository.mjs';
import { registerScheduler } from './scheduler.mjs';

const toolName = 'weixin_reminder';
const parameters = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: ['add', 'list', 'update', 'cancel'] },
    recipient: { type: 'string', enum: ['self', 'partner', 'both'], description: '仅创建时填写。默认 self 提醒自己，明确提醒伴侣用 partner，提醒我们俩用 both。' },
    id: { type: 'string', description: '修改或取消时使用 list 返回的对应提醒 ID' },
    text: { type: 'string', description: '到点直接发送的提醒正文' },
    afterSeconds: { type: 'integer', minimum: 1, description: '延迟多少秒，例如两分钟为 120' },
    at: { type: 'string', description: '一次性北京时间 YYYY-MM-DD HH:mm' },
    time: { type: 'string', description: '周期提醒北京时间 HH:mm' },
    weekdays: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 }, description: '周一到周日为1到7，配合time使用，省略则每天' }
  }
};

export function registerReminders(api) {
  registerBoundTool(api, {
    name: toolName, label: '微信个人和情侣提醒', parameters,
    description: '管理微信定时文字提醒。只在明确要求时给伴侣或双方创建。一次性用 afterSeconds 或 at，重复用 time 和可选 weekdays。list 返回 self 本人、to_partner 发给伴侣、from_partner 收到的提醒。',
  }, ({ target, params }) => manage(databasePath, target, params));
  registerScheduler(api);
}
