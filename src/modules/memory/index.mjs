import { memory } from './repository.mjs';

export async function useMemory(path, target, params, send) {
  const result = memory(path, target, params);
  if (params.notify === true && result.item?.scope === 'shared') {
    const changes = { save: '保存', update: '更新', complete: '完成', reopen: '重新打开', delete: '移除' };
    const message = `共同${result.item.category}已${changes[result.action]}：${result.item.text}`;
    try { result.notified = Boolean(await send(target.partner, message)); }
    catch { result.notified = false; }
  }
  return result;
}
