import { registerRelay } from './src/modules/relay/index.mjs';
import { registerReminders } from './src/modules/reminder/index.mjs';
import { registerSearch } from './src/modules/search/index.mjs';
import { registerMemory } from './src/modules/memory/index.mjs';

export { identify } from './src/core/identity.mjs';
export { manage } from './src/modules/reminder/repository.mjs';
export { deliver } from './src/modules/reminder/scheduler.mjs';

export default {
  id: 'weixin-reminders',
  name: 'we-assistant',
  register(api) {
    registerRelay(api);
    registerReminders(api);
    registerSearch(api);
    registerMemory(api);
  }
};
