import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, lstatSync, mkdtempSync, renameSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const manifest = read('openclaw.plugin.json');
const config = read('deploy/openclaw.example.json');
assert.equal(read('package.json').name, manifest.name);
assert.ok(config.plugins.allow.includes(manifest.id));
for (const agent of ['tt', 'partner']) {
  assert.deepEqual(config.agents.entries[agent].tools.alsoAllow, manifest.contracts.tools);
}
for (const tool of manifest.contracts.tools) assert.ok(config.tools.gatewayPolicy.allow.includes(tool));
const files = readFileSync(join(root, 'deploy/files.txt'), 'utf8').trim().split('\n');
assert.equal(new Set(files).size, files.length);
for (const file of files) {
  assert.match(file, /^(?:index\.mjs|package\.json|openclaw\.plugin\.json|src\/(?:[\w-]+\/)+[\w-]+\.mjs|migrations\/\d{3}_\w+\.sql|prompts\/[\w-]+\.md)$/);
  assert.ok(lstatSync(join(root, file)).isFile(), file);
  if (file.endsWith('.mjs')) execFileSync(process.execPath, ['--check', join(root, file)]);
}
for (const script of ['deploy', 'rollback', 'health-check', 'release-lib']) execFileSync('bash', ['-n', join(root, 'scripts', `${script}.sh`)]);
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
console.log(`Validated ${files.length} release files and ${manifest.contracts.tools.length} tools.`);
