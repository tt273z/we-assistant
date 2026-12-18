#!/bin/bash
set -euo pipefail
archive=${1:?Expected assistant archive}
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
expected=$(LC_ALL=C sort deploy/files.txt)
actual=$(tar -tzf "$archive" | sed -e 's|^\./||' -e '/^$/d' -e '/\/$/d' | LC_ALL=C sort)
[[ "$actual" == "$expected" ]]
tar -xzf "$archive" -C "$scratch"
[[ -z "$(find "$scratch" ! -type f ! -type d -print)" ]]
cp config.example.json "$scratch/settings.local.json"
cp deploy/openclaw.example.json "$scratch/config.json"
cd "$scratch"
WE_ASSISTANT_SETTINGS="$scratch/settings.local.json" OPENCLAW_STATE_DIR="$scratch" OPENCLAW_RELAY_KEY='' node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import plugin from './index.mjs';
const config = JSON.parse(readFileSync('config.json'));
const manifest = JSON.parse(readFileSync('openclaw.plugin.json'));
assert.equal(plugin.id, manifest.id);
const tools = new Map();
plugin.register({ config, on() {}, registerService() {}, registerTool(factory, { name }) { tools.set(name, factory); } });
assert.deepEqual([...tools.keys()].sort(), [...manifest.contracts.tools].sort());
const memory = (agentId, params) => {
  const { accountId, channel, to } = config.cron.agents[agentId].delivery;
  const sessionKey = `agent:${agentId}:${channel}:${accountId}:direct:${to}`;
  return tools.get('we_memory')({ agentId, sessionKey }).execute('ci', params).then(result => result.details);
};
const entry = { action: 'save', category: 'ci', key: 'example' };
const personal = await memory('tt', { ...entry, scope: 'private', text: 'private' });
const shared = await memory('tt', { ...entry, scope: 'shared', text: 'shared' });
const visible = await memory('partner', { action: 'list' });
assert.deepEqual(visible.items.map(item => item.id), [shared.item.id]);
await assert.rejects(memory('partner', { action: 'delete', id: personal.item.id }));
await memory('partner', { action: 'complete', id: shared.item.id });
assert.equal((await memory('tt', { action: 'list', status: 'completed' })).items[0].id, shared.item.id);
console.log('PASS: packaged plugin, shared memory, private isolation (temporary database)');
JS
