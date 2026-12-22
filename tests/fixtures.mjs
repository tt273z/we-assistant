import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routing } from '../src/core/identity.mjs';

process.env.WE_ASSISTANT_SETTINGS = fileURLToPath(new URL('../config.example.json', import.meta.url));

export function fixture(test) {
  const location = mkdtempSync(join(tmpdir(), 'we-assistant-ci-'));
  test.after(() => rmSync(location, { recursive: true, force: true }));
  const accounts = [{ agent: 'tt', accountId: 'account-a', peer: 'user-a' },
    { agent: 'partner', accountId: 'account-b', peer: 'user-b' }];
  const routes = routing(accounts);
  return { routes, accounts, path: join(location, 'test.sqlite'), first: routes.get('tt'), second: routes.get('partner') };
}
