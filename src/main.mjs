import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createResponses, createWeixin } from './transport.mjs';

process.umask(0o077);
const report = entry => console.log(JSON.stringify(entry));

async function main() {
  const mode = process.argv[2];
  const location = process.env.WE_V3_DIR;
  if (!['check', 'serve'].includes(mode) || !location) throw new Error('Missing mode or state directory');
  const directory = resolve(location);
  const directoryInfo = lstatSync(directory);
  const owned = typeof process.getuid !== 'function' || directoryInfo.uid === process.getuid();
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || !owned ||
      directoryInfo.mode & 0o077 || existsSync(join(directory, 'openclaw.json'))) throw new Error('Unsafe state directory');
  function read(name) {
    const path = join(directory, name);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.mode & 0o077 || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
        throw new Error('Unsafe configuration permissions');
      }
      return readFileSync(fd, 'utf8');
    } finally { closeSync(fd); }
  }
  const { baseUrl, agents, port = 18790 } = JSON.parse(read('v3.local.json'));
  if (!Array.isArray(agents) || !agents.length || agents.some(agent => !['tt', 'partner'].includes(agent)) ||
      !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid configuration');
  const accounts = agents.map(agent => {
    const binding = JSON.parse(read(`${agent}.local.json`));
    const notes = existsSync(join(directory, `names-${agent}.md`)) ? read(`names-${agent}.md`) : '';
    createWeixin(binding);
    return { ...binding, agent, notes };
  });
  for (const field of ['agent', 'accountId', 'peer', 'token']) {
    const values = accounts.map(account => account[field]);
    if (values.some(value => !value?.trim() || value !== value.trim()) || new Set(values).size !== values.length) throw new Error('Invalid binding');
  }
  const key = process.env.WE_RELAY_KEY;
  createResponses(baseUrl, key);
  read('settings.local.json');
  process.env.WE_ASSISTANT_SETTINGS = join(directory, 'settings.local.json');
  const { createService } = await import('./service.mjs');
  if (mode === 'check') return report({ event: 'configuration_valid', accounts: accounts.length });
  if (process.env.WE_V3_EXCLUSIVE !== 'yes') throw new Error('Exclusive mode not confirmed');
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  const service = createService({ directory, accounts, baseUrl, key, report });
  try { await service.serve(port, controller.signal); }
  finally { service.close(); }
}

main().catch(error => {
  console.error('V3 startup failed. Check state directory, bindings, HTTPS endpoints, credentials, exclusive mode and port.',
    error.code ?? error.name);
  process.exitCode = 1;
});
