import { DatabaseSync, backup } from 'node:sqlite';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const agents = ['tt', 'partner'];
const read = path => JSON.parse(readFileSync(path, 'utf8'));

function write(path, data) {
  writeFileSync(path, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
}

async function snapshot(source, destination) {
  const database = new DatabaseSync(join(source, 'weixin-reminders.sqlite'), { readOnly: true });
  try {
    if (database.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('Invalid database');
    if (database.prepare(`SELECT 1 FROM reminders WHERE status = 'sending' OR
         (status = 'pending' AND due <= ?) LIMIT 1`).get(Date.now() + 300_000)) throw new Error('Reminder busy');
    const path = join(destination, 'weixin-reminders.sqlite');
    await backup(database, path);
    chmodSync(path, 0o600);
  } finally { database.close(); }
}

function binding(config, agent) {
  const { channel, accountId, to } = config.cron.agents[agent].delivery;
  const matches = config.bindings.filter(item => item.match.channel === channel && item.match.accountId === accountId);
  if (channel !== 'openclaw-weixin' || !/^[a-zA-Z0-9_-]+$/.test(accountId) || !to ||
      matches.length !== 1 || matches[0].agentId !== agent) throw new Error('Invalid binding');
  return { accountId, peer: to };
}

export async function fromV2(source, destination, plugin, notes) {
  const config = read(join(source, 'openclaw.json'));
  const relay = config.models.providers.relay;
  if (relay.api !== 'openai-responses') throw new Error('Unsupported relay');
  mkdirSync(destination, { mode: 0o700 });
  await snapshot(source, destination);
  for (const agent of agents) {
    const { accountId, peer } = binding(config, agent);
    const prefix = join(source, 'openclaw-weixin', 'accounts', accountId);
    const { token, baseUrl, userId } = read(`${prefix}.json`);
    const initialCursor = read(`${prefix}.sync.json`).get_updates_buf;
    const initialToken = read(`${prefix}.context-tokens.json`)[peer];
    if (!token || !initialCursor || !initialToken || (userId && userId !== peer)) throw new Error('Missing or mismatched state');
    write(join(destination, `${agent}.local.json`), { accountId, peer, token, baseUrl, initialCursor, initialToken });
    const name = `names-${agent}.md`;
    copyFileSync(join(notes, name), join(destination, name));
    chmodSync(join(destination, name), 0o600);
  }
  write(join(destination, 'settings.local.json'), read(join(plugin, 'settings.local.json')));
  write(join(destination, 'v3.local.json'), { baseUrl: relay.baseUrl, agents });
}

export async function backToV2(source, destination, original) {
  const config = read(join(original, 'openclaw.json'));
  const database = new DatabaseSync(join(source, 'sessions.sqlite'), { readOnly: true });
  try {
    if (database.prepare("SELECT 1 FROM turns WHERE state IN ('uncertain','sending') LIMIT 1").get()) {
      throw new Error('Unconfirmed messages require review');
    }
    mkdirSync(destination, { mode: 0o700 });
    await snapshot(source, destination);
    const relative = 'openclaw-weixin/accounts';
    mkdirSync(join(destination, relative), { recursive: true, mode: 0o700 });
    for (const agent of agents) {
      const { accountId, peer } = binding(config, agent);
      const account = read(join(source, `${agent}.local.json`));
      const session = database.prepare('SELECT cursor,token FROM sessions WHERE owner=?').get(JSON.stringify([accountId, peer]));
      if (accountId !== account.accountId || peer !== account.peer || !session?.cursor || !session.token ||
          read(join(original, relative, `${accountId}.json`)).token !== account.token) throw new Error('Binding changed');
      const context = `${accountId}.context-tokens.json`;
      write(join(destination, relative, context), { ...read(join(original, relative, context)), [peer]: session.token });
      write(join(destination, relative, `${accountId}.sync.json`), { get_updates_buf: session.cursor });
    }
  } finally { database.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const [mode, ...paths] = process.argv.slice(2);
  try {
    if (mode === 'from-v2' && paths.length === 4) await fromV2(...paths);
    else if (mode === 'back-to-v2' && paths.length === 3) await backToV2(...paths);
    else throw new Error('Incorrect mode');
    console.log('Prepared offline staging directory. No service was changed.');
  } catch {
    console.error('Handoff failed. Do not use a partial directory. Check bindings, files, pending reminders and unconfirmed sends.');
    process.exitCode = 1;
  }
}
