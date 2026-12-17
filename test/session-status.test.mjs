import assert from 'node:assert/strict';
import test from 'node:test';

import { SessionStatus } from '../lib/host/session-status.js';

test('SessionStatus subscribes through ctx.inject when sessionStatus mounts later', async () => {
  let injectCallback = null;
  let injectedDeps = null;
  let disposed = false;
  let effectCleanup = null;
  let changedCount = 0;

  const ctx = {
    get: () => undefined,
    inject(deps, callback) {
      injectedDeps = deps;
      injectCallback = callback;
      return {
        dispose() {
          disposed = true;
          effectCleanup?.();
        },
      };
    },
  };

  const status = new SessionStatus(ctx, {}, {
    onChanged: () => { changedCount += 1; },
  });
  assert.deepEqual(injectedDeps, ['sessionStatus']);
  assert.equal(typeof injectCallback, 'function');

  // Mount sessionStatus after SessionStatus construction (Cordis late-mount).
  let aborted = false;
  const lateService = {
    async *follow(signal) {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      yield {
        type: 'baseline',
        items: [{ sessionId: 's1', completedTurn: 2, readTurn: 1, failed: false, manualUnread: false }],
      };
      yield {
        type: 'changed',
        state: { sessionId: 's1', completedTurn: 3, readTurn: 1, failed: true, manualUnread: false },
      };
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    },
  };

  injectCallback({
    get: (name) => (name === 'sessionStatus' ? lateService : undefined),
    effect(fn) {
      effectCleanup = fn();
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 15));
  const row = status.decorate({ sessionId: 's1', updatedAt: 100 });
  assert.equal(row.unread, true);
  assert.equal(row.lastTurn.turn, 3);
  assert.equal(row.lastTurn.failed, true);
  assert.equal(changedCount, 2);

  status.dispose();
  assert.equal(disposed, true);
  assert.equal(aborted, true);
});
