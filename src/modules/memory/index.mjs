import { databasePath } from '../../core/config.mjs';
import { registerBoundTool } from '../../core/permissions.mjs';
import { sendText } from '../../core/weixin.mjs';
import { memory } from './repository.mjs';
import { definition } from './schema.mjs';

export function registerMemory(api) {
  registerBoundTool(api, definition, async ({ config, target, params }) => {
    const result = memory(databasePath, target, params);
    if (params.notify === true && result.item?.scope === 'shared') {
      const changes = { save: '保存', update: '更新', complete: '完成', reopen: '重新打开', delete: '移除' };
      const message = `共同${result.item.category}已${changes[result.action]}：${result.item.text}`;
      try { result.notified = Boolean(await sendText(api, config, target.partner, message)); }
      catch { result.notified = false; }
    }
    return result;
  });
}
