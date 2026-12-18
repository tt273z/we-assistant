import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const modules = ['index', 'core', 'relay', 'reminders', 'memory', 'search'].map(name => `${name}.mjs`);
const files = [...modules, 'package.json', 'openclaw.plugin.json', 'SOUL.md', 'assistant-guidance.md', 'reminder-guidance.md'];
const read = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const manifest = read('openclaw.plugin.json');
const config = read('deploy/openclaw.example.json');
assert.equal(read('package.json').name, manifest.name);
assert.ok(config.plugins.allow.includes(manifest.id));
for (const agent of ['tt', 'partner']) {
  assert.deepEqual(config.agents.entries[agent].tools.alsoAllow, manifest.contracts.tools);
}
for (const tool of manifest.contracts.tools) assert.ok(config.tools.gatewayPolicy.allow.includes(tool));
for (const file of modules) execFileSync(process.execPath, ['--check', join(root, file)]);
if (!process.argv.includes('--check')) {
  const target = join(root, 'dist');
  mkdirSync(target, { recursive: true });
  for (const file of files) copyFileSync(join(root, file), join(target, file));
}
console.log(`Validated ${modules.length} modules and ${manifest.contracts.tools.length} tool declarations.`);
