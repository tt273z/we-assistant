import { createHash } from 'node:crypto';

export function spaces(target) {
  const personal = `private:${target.owner}`;
  if (!target.partner) return { private: personal };
  const pair = createHash('sha256').update([target.owner, target.partner.owner].sort().join(':')).digest('hex');
  return {
    private: personal, shared: `shared:${pair}`,
    preference: `preference:${pair}:${target.owner}`, other: `preference:${pair}:${target.partner.owner}`
  };
}
