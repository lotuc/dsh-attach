import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSessionBoard } from '../lib/client/session-list.js';
import { withAttachHost } from './helpers/attach-host.mjs';

function boardFor(list) {
  const sessions = list.items.filter((item) => item.origin !== 'subagent');
  return buildSessionBoard({
    sessions,
    allSessions: list.items,
    workspaceView: { items: [], archivedSessionIds: [] },
  });
}

test('Host session status flows into the attention board', async () => {
  await withAttachHost(async ({ client, listeners, services, state }) => {
    // The fixture starts s1 running; make the completed turn observable as an
    // unread completion instead of a running Session.
    state.sessionItems[0].running = false;
    services.sessionStatus.emitTurn('s1', 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    let board = boardFor(await client.request('session.list'));
    assert.deepEqual(board.counts, { needs: 0, working: 0, finished: 1, idle: 0, total: 1 });
    assert.equal(board.rows[0].status, 'finished');
    assert.equal(board.rows[0].detail, 'done');

    const approval = listeners.get('approval/request');
    assert.equal(typeof approval, 'function');
    void approval({
      agent: { session: { id: 's1' } },
      toolName: 'Bash',
      callId: 'call-1',
      signal: new AbortController().signal,
    }, () => {});

    board = boardFor(await client.request('session.list'));
    assert.deepEqual(board.counts, { needs: 1, working: 0, finished: 0, idle: 0, total: 1 });
    assert.equal(board.rows[0].status, 'needs');
    assert.equal(board.rows[0].detail, 'approval · Bash');
  });
});

test('a plan-review question is labelled as a plan review', async () => {
  await withAttachHost(async ({ client, listeners }) => {
    const question = listeners.get('user-questions/request');
    assert.equal(typeof question, 'function');
    void question({
      agent: { session: { id: 's1' } },
      questions: [{ intent: { kind: 'plan-review' }, question: 'Approve the plan?' }],
    }, () => {});

    const list = await client.request('session.list');
    const item = list.items.find((entry) => entry.sessionId === 's1');
    assert.equal(item.pending.kind, 'plan review');
    assert.equal(buildSessionBoard({
      sessions: list.items.filter((entry) => entry.origin !== 'subagent'),
      allSessions: list.items,
      workspaceView: { items: [], archivedSessionIds: [] },
    }).rows[0].detail, 'plan review');
  });
});
