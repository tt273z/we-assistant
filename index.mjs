import { registerRelay } from './relay.mjs';
import { registerReminders } from './reminders.mjs';
import { registerSearch } from './search.mjs';
import { registerMemory } from './memory.mjs';

export { identify } from './core.mjs';
export { manage, deliver } from './reminders.mjs';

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
