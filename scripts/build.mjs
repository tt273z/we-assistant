import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, lstatSync, mkdtempSync, renameSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = readFileSync(join(root, 'deploy/files.txt'), 'utf8').trim().split('\n');
assert.equal(new Set(files).size, files.length);
assert.ok(files.includes('v3/main.mjs') && files.includes('v3/service.mjs'));
for (const file of files) {
  assert.match(file, /^(?:package\.json|config\.example\.json|v3\/[\w-]+\.mjs|src\/(?:[\w-]+\/)+[\w-]+\.mjs|migrations\/\d{3}_\w+\.sql|prompts\/[\w-]+\.md)$/);
  assert.ok(lstatSync(join(root, file)).isFile(), file);
  if (file.endsWith('.mjs')) execFileSync(process.execPath, ['--check', join(root, file)]);
}
for (const script of ['scripts/handoff.mjs', 'v3/bench.mjs']) execFileSync(process.execPath, ['--check', join(root, script)]);
execFileSync('bash', ['-n', join(root, 'deploy', 'verify.sh')]);
if (!process.argv.includes('--check')) {
  const target = join(root, 'dist');
  const stage = mkdtempSync(join(root, '.build-'));
  try {
    for (const file of files) {
      mkdirSync(dirname(join(stage, file)), { recursive: true });
      copyFileSync(join(root, file), join(stage, file));
    }
    if (existsSync(target)) {
      assert.ok(lstatSync(target).isDirectory());
      rmSync(target, { recursive: true });
    }
    renameSync(stage, target);
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true });
  }
}
console.log(`Validated ${files.length} V3 release files.`);
