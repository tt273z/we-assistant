import { names } from '../src/core/config.mjs';
import { addSharedMovie, memory } from '../src/modules/memory/repository.mjs';

const watchlist = { scope: 'shared', category: '电影' };
const labels = { private: '私人记忆', shared: '共同清单', preference: '共享偏好' };
const actions = { save: '已保存到', update: '已更新', complete: '已完成', reopen: '已重新打开', delete: '已移除' };

function movieReceipt(result, title) {
  if (!result.existing) return `已将《${title}》加入共同待看片单。`;
  if (result.item.status === 'completed') return `《${title}》已标为已看。要重新加入共同待看片单吗？`;
  return `《${title}》已在共同待看片单中。`;
}

function movieList(result, status) {
  if (result.nextOffset != null) return;
  const label = status === 'active' ? '待看' : '已看';
  if (!result.items.length) return `共同片单中还没有${label}电影。`;
  const lines = result.items.map((item, index) => {
    const detail = item.text.toLowerCase().includes(item.key) ? item.text : `${item.key}：${item.text}`;
    return `${index + 1}. ${detail}`;
  });
  const text = `共同${label}片单（${lines.length} 部）\n${lines.join('\n')}`;
  if (text.length <= 3500) return text;
}

export function watchlistCommand(text, path, target, reserveTurn) {
  if (!target.partner) return;
  const addition = text.match(/^(?:请)?(?:帮我)?(?:把|将)\s*《([^《》\r\n]{1,100})》\s*(?:加入|添加到|加到)(?:我们的|咱们的|共同的?)(?:待看)?(?:片单|电影清单)[。！!]?$/u);
  if (addition) {
    const title = addition[1].trim();
    if (!title || title.normalize('NFKC').length > 100) return;
    reserveTurn();
    return movieReceipt(addSharedMovie(path, target, title), title);
  }
  const list = text.match(/^(?:请)?(?:帮我)?(?:看看|查看|列出|显示|查一下)?(?:我们的|咱们的|共同的?)(待看|已看)(?:片单|电影清单|电影)(?:有哪些|有什么)?[？?。！!]?$/u);
  if (list) {
    const status = list[1] === '待看' ? 'active' : 'completed';
    return movieList(memory(path, target, { ...watchlist, action: 'list', status }), status);
  }
}

export function isSimpleMovieAdd(params) {
  return params.action === 'save' && params.scope === 'shared' && params.category === '电影' &&
    !params.notify && params.key && (params.text == null || params.text === params.key);
}

function memoryReceipt(params, result) {
  if (params.action === 'list' && params.scope === 'shared' && params.category === '电影' &&
      ['active', 'completed'].includes(params.status) &&
      Object.keys(params).every(key => ['action', 'scope', 'category', 'status'].includes(key))) {
    return movieList(result, params.status);
  }
  if (!result.item || result.action !== params.action) return;
  if (result.existing != null) return movieReceipt(result, params.key);
  if (params.action === 'save' && result.item.status !== 'active') return;
  const { scope, category, key, text } = result.item;
  const notification = params.notify ? (result.notified ? '已通知对方。' : '未确认通知送达。') : '';
  return `${actions[result.action]}${labels[scope]}（${category}）：${key === text ? text : `${key}：${text}`}。${notification}`;
}

function reminderReceipt(params, result, target) {
  if (params.action === 'cancel' && result.cancelled) return `已取消提醒（${result.cancelled}）。`;
  if (!['add', 'update'].includes(params.action)) return;
  const entries = result.reminders ?? [result];
  if (entries.some(entry => entry.status !== 'pending')) return;
  return entries.map(entry => {
    const recipient = entry.direction === 'self' ? '你' : names[target.partner.agent].label;
    const repeat = entry.repeat;
    const days = repeat && (new Set(repeat.weekdays).size === 7 ? '每天' : `每周${repeat.weekdays.map(day => '一二三四五六日'[day - 1]).join('、')}`);
    const time = repeat ? `${days} ${repeat.time}（下次 ${entry.beijingTime}）` : entry.beijingTime;
    return `已${params.action === 'add' ? '设置' : '更新'}提醒（${entry.id}）：北京时间 ${time} 提醒${recipient}：${entry.text}`;
  }).join('\n');
}

export function confirmation(name, params, result, target, round, lookup) {
  const modifiesExisting = ['update', 'complete', 'reopen', 'delete', 'cancel'].includes(params.action);
  if (round > 0 || modifiesExisting) {
    if (round !== 1 || lookup?.name !== name) return;
    const sameItem = modifiesExisting && params.id && lookup.id === params.id;
    const sameMovie = isSimpleMovieAdd(params) && lookup.movie === params.key;
    if (!sameItem && !sameMovie) return;
  }
  if (name === 'we_memory') return memoryReceipt(params, result);
  if (name === 'weixin_reminder') return reminderReceipt(params, result, target);
}

export function lookupEvidence(name, params, result) {
  if (!['list', 'search'].includes(params.action)) return;
  const items = name === 'we_memory' ? result.items : result;
  if (result.nextOffset != null || params.offset || !Array.isArray(items)) return;
  const movie = name === 'we_memory' && params.scope === 'shared' && params.category === '电影' ? params.key : undefined;
  return { name, id: items.length === 1 ? items[0].id : undefined, movie };
}
