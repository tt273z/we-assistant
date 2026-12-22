import { readFileSync } from 'node:fs';
const settings = process.env.WE_ASSISTANT_SETTINGS || new URL('../../settings.local.json', import.meta.url);
export const names = JSON.parse(readFileSync(settings, 'utf8'));
for (const agent of ['tt', 'partner']) {
  const entry = names[agent];
  if (!entry || ![entry.label, entry.reminder, entry.relay].every(value => typeof value === 'string' && value.trim()) ||
      !Array.isArray(entry.aliases) || !entry.aliases.every(value => typeof value === 'string' && value.trim())) {
    throw new Error('Invalid settings for ' + agent);
  }
}
