export function createTyping(peer, request, report) {
  let ticket;
  let expires = 0;
  let queue = Promise.resolve();

  async function status(value, phase) {
    const response = await request('sendtyping', {
      ilink_user_id: peer, typing_ticket: value, status: phase === 'cancel' ? 2 : 1
    }, AbortSignal.timeout(3000));
    if (response?.ret || response?.errcode) throw new Error('Typing rejected');
  }

  function start(contextToken) {
    let stopped = false;
    let sentWith;
    let timer;
    function enqueue(phase) {
      queue = queue.then(async () => {
        const begin = performance.now();
        try {
          if (phase === 'cancel') {
            if (!sentWith) return;
            await status(sentWith, phase);
          } else {
            if (stopped) return;
            if (!ticket || Date.now() >= expires) {
              const config = await request('getconfig', { ilink_user_id: peer, context_token: contextToken }, AbortSignal.timeout(3000));
              if (config?.ret || config?.errcode || typeof config?.typing_ticket !== 'string' || !config.typing_ticket) {
                throw new Error('Missing typing ticket');
              }
              ticket = config.typing_ticket;
              expires = Date.now() + 12 * 3600_000;
            }
            if (stopped) return;
            sentWith = ticket;
            await status(ticket, phase);
          }
          report({ event: 'typing', phase, ok: true, elapsedMs: Math.round(performance.now() - begin) });
        } catch {
          ticket = undefined;
          report({ event: 'typing', phase, ok: false });
        }
        if (!stopped) timer = setTimeout(() => enqueue('refresh'), 5000).unref();
      });
    }
    enqueue('start');
    return () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      enqueue('cancel');
    };
  }

  return { start, drain: () => queue };
}
