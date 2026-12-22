import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

function state(test, mode = 0o700) {
  const directory = mkdtempSync(join(tmpdir(), 'we-v3-start-'));
  test.after(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, mode);
  copyFileSync(join(root, 'config.example.json'), join(directory, 'settings.local.json'));
  writeFileSync(join(directory, 'v3.local.json'), JSON.stringify({ agents: ['tt'], baseUrl: 'https://relay.example.org/v1' }));
  writeFileSync(join(directory, 'tt.local.json'), JSON.stringify({ accountId: 'account-tt', peer: 'peer-tt', token: 'token-tt' }));
  for (const name of ['settings.local.json', 'v3.local.json', 'tt.local.json']) chmodSync(join(directory, name), 0o600);
  return directory;
}

function check(directory) {
  return spawnSync(process.execPath, ['src/main.mjs', 'check'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, WE_V3_DIR: directory, WE_RELAY_KEY: 'test-key' }
  });
}

test('V3 startup check requires a private state directory and regular private files', test => {
  const directory = state(test);
  assert.equal(check(directory).status, 0);
  chmodSync(join(directory, 'tt.local.json'), 0o644);
  assert.equal(check(directory).status, 1);
  chmodSync(join(directory, 'tt.local.json'), 0o600);

  const secret = join(directory, 'real.json');
  writeFileSync(secret, JSON.stringify({ accountId: 'account-tt', peer: 'peer-tt', token: 'token-tt' }), { mode: 0o600 });
  rmSync(join(directory, 'tt.local.json'));
  symlinkSync(secret, join(directory, 'tt.local.json'));
  assert.equal(check(directory).status, 1);
  rmSync(join(directory, 'tt.local.json'));
  writeFileSync(join(directory, 'tt.local.json'), JSON.stringify({ accountId: 'account-tt', peer: 'peer-tt', token: 'token-tt' }));
  chmodSync(join(directory, 'tt.local.json'), 0o600);

  chmodSync(directory, 0o755);
  assert.equal(check(directory).status, 1);
  chmodSync(directory, 0o700);

  const link = join(directory, 'linked');
  symlinkSync(directory, link);
  assert.equal(check(link).status, 1);
});
