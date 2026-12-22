import { randomUUID } from 'node:crypto';
import { openStore } from '../../core/database.mjs';
import { spaces } from '../../core/permissions.mjs';
import { actions, scopes, preferenceCategories, definition } from './schema.mjs';

function clean(value, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) throw new Error(`请提供非空且不超过 ${maxLength} 字的内容。`);
  return text;
}

function normalize(value) {
  return clean(value, 100).normalize('NFKC').replace(/^《(.+)》$/u, '$1').replace(/\s+/gu, ' ').toLowerCase();
}

function present(row, target) {
  return {
    id: row.id, scope: row.scope, owner: row.owner === target.owner ? 'self' : 'partner',
    category: row.category, key: row.item_key, text: row.body,
    status: row.completed_at === null ? 'active' : 'completed',
    updatedAt: new Date(row.updated_at).toISOString(),
    completedAt: row.completed_at === null ? null : new Date(row.completed_at).toISOString()
  };
}

function list(database, target, params, access) {
  const visible = Object.values(access);
  const filters = [`space IN (${visible.map(() => '?').join(',')})`];
  const values = [...visible];
  if (params.scope) { filters.push('scope=?'); values.push(params.scope); }
  if (params.category) { filters.push('category=?'); values.push(normalize(params.category)); }
  if (params.id) { filters.push('id=?'); values.push(params.id); }
  if (params.key) { filters.push('item_key=?'); values.push(normalize(params.key)); }
  if (params.status === 'active') filters.push('completed_at IS NULL');
  if (params.status === 'completed') filters.push('completed_at IS NOT NULL');
  if (params.completedMonth) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.completedMonth)) throw new Error('月份格式为 YYYY-MM。');
    filters.push("strftime('%Y-%m',completed_at/1000,'unixepoch','+8 hours')=?");
    values.push(params.completedMonth);
  }
  if (params.action === 'search' || params.query) {
    filters.push("instr(lower(category || ' ' || item_key || ' ' || body),?)>0");
    values.push(normalize(params.query));
  }
  const offset = params.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效分页起点。');
  const rows = database.prepare(`SELECT * FROM memories WHERE ${filters.join(' AND ')} ORDER BY updated_at DESC,id LIMIT 16 OFFSET ?`).all(...values, offset);
  return { items: rows.slice(0, 15).map(row => present(row, target)), nextOffset: rows.length > 15 ? offset + 15 : null };
}

function save(database, target, params, access, now) {
  const scope = params.scope ?? 'private';
  if (!access[scope]) throw new Error('双方绑定不完整，不能共享。');
  const category = normalize(params.category);
  const key = normalize(params.key);
  const body = clean(params.text ?? params.key, scope === 'preference' ? 120 : 500);
  if (scope === 'preference' && !preferenceCategories.includes(category)) throw new Error('该分类不支持自动共享偏好。');
  if (params.notify && scope !== 'shared') throw new Error('仅共同条目可以通知对方。');
  return database.prepare(`INSERT INTO memories(id,space,owner,scope,category,item_key,body,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(space,category,item_key) DO UPDATE SET
    body=excluded.body,updated_at=excluded.updated_at RETURNING *`)
    .get(randomUUID(), access[scope], target.owner, scope, category, key, body, now, now);
}

function change(database, params, access, now) {
  const editable = [access.private, access.shared, access.preference].filter(Boolean);
  const row = database.prepare(`SELECT * FROM memories WHERE id=? AND space IN (${editable.map(() => '?').join(',')})`)
    .get(clean(params.id, 64), ...editable);
  if (!row || (params.scope && params.scope !== row.scope)) throw new Error('未找到可修改的记录。');
  if (params.notify && row.scope !== 'shared') throw new Error('仅共同条目可以通知对方。');
  if (params.action === 'delete') {
    database.prepare('DELETE FROM memories WHERE id=? AND space=?').run(row.id, row.space);
    return row;
  }
  if (params.action === 'update') {
    const key = params.key == null ? row.item_key : normalize(params.key);
    const category = params.category == null ? row.category : normalize(params.category);
    if (row.scope === 'preference' && !preferenceCategories.includes(category)) throw new Error('偏好分类不允许。');
    const body = clean(params.text ?? row.body, row.scope === 'preference' ? 120 : 500);
    return database.prepare('UPDATE memories SET item_key=?,category=?,body=?,updated_at=? WHERE id=? AND space=? RETURNING *')
      .get(key, category, body, now, row.id, row.space);
  }
  const completedAt = params.action === 'complete' ? row.completed_at ?? now : null;
  return database.prepare('UPDATE memories SET completed_at=?,updated_at=? WHERE id=? AND space=? RETURNING *')
    .get(completedAt, now, row.id, row.space);
}

export function addSharedMovie(path, target, title, now = Date.now()) {
  const access = spaces(target);
  if (!access.shared) throw new Error('双方绑定不完整，不能共享。');
  const params = { scope: 'shared', category: '电影', key: title };
  const database = openStore(path);
  try {
    database.exec('BEGIN IMMEDIATE');
    const [existing] = list(database, target, params, access).items;
    const item = existing ?? present(save(database, target, params, access, now), target);
    database.exec('COMMIT');
    return { action: 'save', item, existing: Boolean(existing) };
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
    database.close();
  }
}

export function memory(path, target, params, now = Date.now()) {
  if (!actions.includes(params.action) || (params.scope != null && !scopes.includes(params.scope))) throw new Error('不支持该记忆操作。');
  if (Object.keys(params).some(field => !Object.hasOwn(definition.parameters.properties, field))) throw new Error('不能自行指定用户或存储空间。');
  const access = spaces(target);
  const database = openStore(path);
  try {
    if (params.action === 'list' || params.action === 'search') return list(database, target, params, access);
    database.exec('BEGIN IMMEDIATE');
    const row = params.action === 'save' ? save(database, target, params, access, now) : change(database, params, access, now);
    database.exec('COMMIT');
    return { action: params.action, item: present(row, target) };
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
    database.close();
  }
}
