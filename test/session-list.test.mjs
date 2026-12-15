import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSessionBoard, sessionDetails, sessionLabel, shouldCollapseIdle } from '../lib/client/session-list.js';

const now = Date.now();

function session(id, overrides = {}) {
  return {
    sessionId: id,
    title: `Session ${id}`,
    updatedAt: now,
    running: false,
    cwd: '/work',
    origin: 'session',
    pending: null,
    pendingKnown: true,
    lastTurn: null,
    unread: false,
    ...overrides,
  };
}

const s1 = session('s1', { updatedAt: now - 10_000 });
const s2 = session('s2', { updatedAt: now - 5_000, running: true });
const s3 = session('s3', { cwd: '/other', updatedAt: now - 20_000 });
const s4 = session('s4', { cwd: '/archived', updatedAt: now - 30_000 });
const child = session('child', {
  origin: 'subagent',
  parentSessionId: 's2',
  running: true,
  cwd: '/work',
});

const workspaceView = {
  archivedSessionIds: ['s4'],
  items: [
    { workspaceId: 'w1', title: 'Main', path: '/work', sessionIds: ['s1', 's2'] },
  ],
};

test('builds one flat row per visible session with metadata after the title', () => {
  const { items } = buildSessionBoard({
    sessions: [s1, s2, s3, s4],
    workspaceView,
    allSessions: [s1, s2, s3, s4, child],
    currentSessionId: 's2',
  });
  const sessions = items.filter((item) => item.kind === 'session');

  assert.equal(sessions.length, 3);
  assert.deepEqual(sessions.map((item) => item.value), ['s2', 's1', 's3']);
  assert.equal(sessions[0].flat, true);
  assert.equal(sessions[0].current, true);
  assert.equal(sessions[0].label, 'Session s2 · Main');
  assert.equal(sessions[0].table, true);
  assert.equal(sessions[0].columns[0].text, 'running');
  assert.equal(sessions[0].path, '/work');
  assert.equal(sessions[0].columns[1].text, '1/1');
  assert.match(sessions[0].columns[2].text, /ago/);
  assert.equal(sessions.some((item) => item.value === 's4'), false);
});

test('uses cwd basename as a fallback workspace label', () => {
  const { items } = buildSessionBoard({
    sessions: [s3],
    workspaceView: { items: [], archivedSessionIds: [] },
  });
  const [item] = items.filter((candidate) => candidate.kind === 'session');
  assert.equal(item.label, 'Session s3 · other');
  assert.equal(item.path, '/other');
});

test('sessionLabel falls back to a stable untitled label', () => {
  assert.equal(sessionLabel({ sessionId: '1234567890', title: '' }), '(untitled) 12345678');
});

test('pins sort before unpinned sessions and archived rows are opt-in', () => {
  const pinnedView = { ...workspaceView, pinnedSessionIds: ['s3'] };
  const { items } = buildSessionBoard({
    sessions: [s1, s2, s3, s4],
    workspaceView: pinnedView,
    allSessions: [s1, s2, s3, s4, child],
    currentSessionId: 's2',
    includeArchived: true,
  });
  const sessions = items.filter((item) => item.kind === 'session');

  assert.deepEqual(sessions.map((item) => item.value), ['s2', 's3', 's1', 's4']);
  assert.equal(sessions[1].pinned, true);
  assert.match(sessions[1].label, / ◆$/u);
  assert.equal(sessions[3].archived, true);
  assert.match(sessions[3].label, /· archived$/u);
});

test('groups sessions by attention and keeps pending above running and unread', () => {
  const pending = session('needs', {
    updatedAt: now - 1_000,
    running: true,
    pending: { kind: 'approval', toolName: 'Bash', at: now - 12_000, count: 1 },
    unread: true,
    lastTurn: { turn: 2, at: now - 2_000, failed: false },
  });
  const working = session('working', { running: true, unread: true, lastTurn: { turn: 1, at: now - 4_000, failed: true } });
  const done = session('done', { unread: true, lastTurn: { turn: 3, at: now - 6_000, failed: false } });
  const failed = session('failed', { unread: true, lastTurn: { turn: 4, at: now - 7_000, failed: true } });
  const idle = session('idle');
  const { items, counts } = buildSessionBoard({
    sessions: [idle, done, working, pending, failed],
    workspaceView: { items: [], archivedSessionIds: [] },
  });

  assert.deepEqual(counts, { needs: 1, working: 1, finished: 2, idle: 1, total: 5 });
  assert.deepEqual(
    items.filter((item) => item.kind === 'group').map((item) => item.groupKey),
    ['needs', 'working', 'finished', 'idle'],
  );
  assert.deepEqual(
    items.filter((item) => item.kind === 'session').map((item) => item.value),
    ['needs', 'working', 'failed', 'done', 'idle'],
  );
  assert.equal(items.find((item) => item.value === 'needs')?.detail, 'approval · Bash');
  assert.equal(items.find((item) => item.value === 'working')?.status, 'working');
});

test('filters the board to one attention group without changing the counts', () => {
  const pending = session('needs', { pending: { kind: 'question', toolName: null, at: now - 5_000, count: 1 } });
  const working = session('working', { running: true });
  const { items, counts } = buildSessionBoard({
    sessions: [pending, working],
    workspaceView: { items: [], archivedSessionIds: [] },
    filter: 'needs',
  });

  assert.deepEqual(counts, { needs: 1, working: 1, finished: 0, idle: 0, total: 2 });
  assert.deepEqual(items.filter((item) => item.kind === 'group').map((item) => item.groupKey), ['needs']);
  assert.deepEqual(items.filter((item) => item.kind === 'session').map((item) => item.value), ['needs']);
});

test('degrades to working and idle when the Host has no status capability', () => {
  const pending = session('needs', { pending: { kind: 'approval', toolName: 'Bash', at: now, count: 1 } });
  const done = session('done', { unread: true, lastTurn: { turn: 1, at: now, failed: false } });
  const working = session('working', { running: true });
  const { items, counts } = buildSessionBoard({
    sessions: [pending, done, working],
    workspaceView: { items: [], archivedSessionIds: [] },
    statusSupported: false,
  });

  assert.deepEqual(counts, { needs: 0, working: 1, finished: 0, idle: 2, total: 3 });
  assert.deepEqual(items.filter((item) => item.kind === 'group').map((item) => item.groupKey), ['working', 'idle']);
});

test('details expand only facts already on the row', () => {
  const row = session('auth', {
    title: 'auth refactor',
    cwd: '/work/api',
    agentPreset: 'default',
    model: { provider: 'deepseek', model: 'v4' },
    running: true,
    pending: { kind: 'approval', toolName: 'Bash', at: now - 12_000, count: 1 },
    pendingKnown: true,
    lastTurn: { turn: 2, at: now - 60_000, failed: true },
    unread: true,
  });
  const { items } = buildSessionBoard({
    sessions: [row],
    workspaceView: { items: [], archivedSessionIds: [] },
  });
  const [item] = items.filter((candidate) => candidate.kind === 'session');
  const details = sessionDetails(item);

  assert.match(details, /auth refactor/u);
  assert.match(details, /path {6}\/work\/api/u);
  assert.match(details, /preset {4}default · deepseek\/v4/u);
  assert.match(details, /status {4}waiting for approval/u);
  assert.match(details, /tool {6}Bash/u);
  assert.match(details, /last turn failed/u);
  assert.match(details, /session {3}auth/u);
});

test('folds a long idle history only when there is active work and the current session is visible', () => {
  assert.equal(shouldCollapseIdle({ idle: 21, active: 1 }), true);
  assert.equal(shouldCollapseIdle({ idle: 20, active: 1 }), false);
  assert.equal(shouldCollapseIdle({ idle: 200, active: 0 }), false);
  assert.equal(shouldCollapseIdle({ idle: 200, active: 1, currentIsIdle: true }), false);
});
