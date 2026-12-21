import { createHash } from 'node:crypto';
import { identify } from './identity.mjs';

export function spaces(target) {
  const personal = `private:${target.owner}`;
  if (!target.partner) return { private: personal };
  const pair = createHash('sha256').update([target.owner, target.partner.owner].sort().join(':')).digest('hex');
  return {
    private: personal, shared: `shared:${pair}`,
    preference: `preference:${pair}:${target.owner}`, other: `preference:${pair}:${target.partner.owner}`
  };
}

export function registerBoundTool(api, definition, run) {
  api.registerTool(context => ({
    ...definition,
    async execute(_callId, params, signal) {
      const config = context.getRuntimeConfig?.() ?? context.config ?? api.config;
      const target = identify(config, context);
      if (!target) throw new Error('仅支持已绑定的本人微信私聊。');
      context.assertInvocationCurrent?.();
      const details = await run({ api, config, target, params, signal, runId: context.runId });
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    }
  }), { name: definition.name, optional: true });
}
