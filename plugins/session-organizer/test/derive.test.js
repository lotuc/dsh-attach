import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAgentCounts,
  buildAttention,
  buildBoard,
  buildRows,
  buildStream,
  buildTagCounts,
  countTaggedRoots,
  dayBucket,
  displayPath,
  isVisibleSession,
  rowRunning,
  rowState,
  runKind,
  selectSessions,
  sessionHint,
  tagActivityItems,
  workspaceLabel,
  NO_WORKSPACE_SECTION,
  UNTAGGED_SECTION,
  tagSectionKey,
  workspaceSectionKey,
} from '../src/client/derive.js';
import { FLAT_GROUP, TAG_GROUP, TIMELINE_GROUP, WORKSPACE_GROUP } from '../src/shared/document.js';

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();
const DAY = 86_400_000;
const t = key => key;

function session(id, overrides = {}) {
  return {
    id,
    title: `Title ${id}`,
    displayTitle: `Display ${id}`,
    cwd: '/work/alpha',
    updatedAt: NOW,
    ...overrides,
  };
}

function baseInput(overrides = {}) {
  return {
    archived: new Set(),
    pinned: new Set(),
    workspaceBySession: new Map(),
    tags: {},
    showArchived: false,
    query: '',
    filterTag: null,
    statuses: new Map(),
    agents: {},
    now: NOW,
    ...overrides,
  };
}

function rowsOf(sessions, overrides = {}) {
  return buildRows(baseInput({ sessions, ...overrides })).rows;
}

function listOf(...rows) {
  return {
    ids: rows.map(row => row.id),
    byId: Object.fromEntries(rows.map(row => [row.id, row])),
  };
}

test('buildAgentCounts groups nested and cold subagents under their root', () => {
  const counts = buildAgentCounts(listOf(
    { id: 'root', running: false },
    { id: 'sub-1', origin: 'subagent', parentId: 'root', running: true },
    { id: 'sub-2', origin: 'subagent', parentId: 'sub-1', running: true },
    { id: 'sub-3', origin: 'subagent', parentId: 'sub-1', running: false },
    { id: 'other-root', running: true },
  ));
  assert.deepEqual(counts, { root: { total: 3, running: 2 } });
});

test('buildAgentCounts stops at the first non-subagent ancestor', () => {
  const counts = buildAgentCounts(listOf(
    { id: 'root' },
    { id: 'fork', parentId: 'root' },
    { id: 'sub', origin: 'subagent', parentId: 'fork', running: true },
  ));
  assert.deepEqual(counts, { fork: { total: 1, running: 1 } });
});

test('buildAgentCounts ignores orphans, cycles and non-subagent rows', () => {
  const counts = buildAgentCounts(listOf(
    { id: 'root', running: false },
    { id: 'orphan', origin: 'subagent', parentId: 'ghost', running: true },
    { id: 'a', origin: 'subagent', parentId: 'b', running: true },
    { id: 'b', origin: 'subagent', parentId: 'a', running: true },
    { id: 'self', origin: 'subagent', parentId: 'self', running: true },
    { id: 'plain', parentId: 'root', running: true },
  ));
  assert.deepEqual(counts, {});
});

test('buildAgentCounts tolerates an empty or missing list', () => {
  assert.deepEqual(buildAgentCounts(undefined), {});
  assert.deepEqual(buildAgentCounts({ ids: [], byId: {} }), {});
  assert.deepEqual(buildAgentCounts({ ids: ['missing'], byId: {} }), {});
});

test('rowRunning counts the own turn and running subagents', () => {
  const idle = { status: undefined, session: { running: false }, agents: null };
  assert.equal(rowRunning(idle), false);
  assert.equal(rowRunning({ ...idle, status: { running: true } }), true);
  assert.equal(rowRunning({ ...idle, session: { running: true } }), true);
  assert.equal(rowRunning({ ...idle, agents: { total: 3, running: 1 } }), true);
});

test('runKind separates the own turn from subagents', () => {
  const base = { session: { running: false }, agents: null };
  assert.equal(runKind(base), null);
  assert.equal(runKind({ ...base, status: { running: true } }), 'own');
  assert.equal(runKind({ ...base, session: { running: true } }), 'own');
  assert.equal(runKind({ ...base, agents: { total: 1, running: 1 } }), 'agents');
  assert.equal(runKind({ ...base, session: { running: true }, agents: { total: 1, running: 1 } }), 'own');
});

test('isVisibleSession is the one archive visibility rule', () => {
  const archived = new Set(['hidden']);
  assert.equal(isVisibleSession('hidden', archived, false), false);
  assert.equal(isVisibleSession('hidden', archived, true), true);
  assert.equal(isVisibleSession('shown', archived, false), true);
});

test('rowState applies the shared priority', () => {
  const base = { status: undefined, session: { running: false }, agents: null };
  assert.equal(rowState(base), 'idle');
  assert.equal(rowState({ ...base, status: { pendingInteraction: null } }), 'idle');
  assert.equal(rowState({ ...base, status: { completionUnread: true } }), 'unread');
  assert.equal(rowState({ ...base, session: { running: true }, status: { completionUnread: true } }), 'running');
  assert.equal(rowState({ ...base, agents: { total: 1, running: 1 }, status: { completionUnread: true } }), 'running');
  assert.equal(rowState({ ...base, status: { pendingInteraction: {}, completionUnread: true } }), 'needs');
});

test('dayBucket splits at local midnight', () => {
  assert.equal(dayBucket(NOW, NOW), 'today');
  assert.equal(dayBucket(NOW - DAY, NOW), 'yesterday');
  assert.equal(dayBucket(NOW - 3 * DAY, NOW), 'week');
  assert.equal(dayBucket(NOW - 10 * DAY, NOW), 'earlier');
});

test('buildRows filters archive, query and tag, then sorts newest first', () => {
  const sessions = [
    session('old', { updatedAt: NOW - 3 * DAY }),
    session('new', { updatedAt: NOW }),
    session('archived', { updatedAt: NOW - DAY }),
    session('hidden', { updatedAt: NOW - 2 * DAY }),
  ];
  const result = buildRows(baseInput({
    sessions,
    archived: new Set(['archived']),
    tags: { new: ['Review'] },
    query: 'review',
    filterTag: 'review',
    agents: { new: { total: 1, running: 1 } },
  }));
  assert.deepEqual(result.rows.map(row => row.id), ['new']);
  assert.equal(result.archivedHidden, 1);
  assert.deepEqual(result.rows[0].tags, ['Review']);
  assert.deepEqual(result.rows[0].agents, { total: 1, running: 1 });

  const shown = buildRows(baseInput({ sessions, archived: new Set(['archived']), showArchived: true }));
  assert.deepEqual(shown.rows.map(row => row.id), ['new', 'archived', 'hidden', 'old']);
  assert.equal(shown.archivedHidden, 0);
});

test('buildRows matches workspace titles and paths in the query', () => {
  const workspace = { workspaceId: 'w1', title: 'Alpha WS', path: '/work/alpha' };
  const sessions = [session('one', { title: '', displayTitle: '' })];
  const byWorkspace = new Map([['one', workspace]]);
  assert.equal(rowsOf(sessions, { workspaceBySession: byWorkspace, query: 'alpha ws' }).length, 1);
  assert.equal(rowsOf(sessions, { workspaceBySession: byWorkspace, query: '/work/alpha' }).length, 1);
  assert.equal(rowsOf(sessions, { workspaceBySession: byWorkspace, query: 'missing' }).length, 0);
});

test('buildTagCounts counts visible Sessions and keeps a zero-count selection', () => {
  const sessions = [session('a'), session('b'), session('c')];
  const counts = buildTagCounts({
    sessions,
    tags: { a: ['Review', 'bug'], b: ['review'], c: ['bug'] },
    archived: new Set(['b']),
    showArchived: false,
    filterTag: 'needs-review',
  });
  assert.deepEqual(counts, [
    ['bug', { label: 'bug', count: 2 }],
    ['review', { label: 'Review', count: 1 }],
    ['needs-review', { label: 'needs-review', count: 0 }],
  ]);
});

test('buildAttention puts pending before running and does not repeat pinned rows', () => {
  const statuses = new Map([
    ['needs', { pendingInteraction: {} }],
    ['running', { running: true }],
    ['agent', {}],
  ]);
  const rows = rowsOf([session('needs'), session('running'), session('agent'), session('pinned')], {
    statuses,
    agents: { agent: { total: 2, running: 1 } },
    pinned: new Set(['needs', 'pinned']),
  });
  const focus = buildAttention(rows);
  assert.deepEqual(focus.needs.map(row => row.id), ['needs']);
  assert.deepEqual(focus.active.map(row => row.id).sort(), ['agent', 'running']);
  assert.deepEqual(focus.pinned.map(row => row.id), ['pinned']);
});

test('buildBoard partitions rows and summarizes Earlier', () => {
  const statuses = new Map([
    ['needs', { pendingInteraction: {} }],
    ['running', { running: true }],
    ['agent', {}],
  ]);
  const sessions = [
    session('needs'), session('running'), session('agent'),
    session('today'), session('old', { updatedAt: NOW - 12 * DAY }), session('oldPinned', { updatedAt: NOW - 10 * DAY }),
  ];
  const rows = rowsOf(sessions, {
    statuses,
    agents: { agent: { total: 1, running: 1 } },
    pinned: new Set(['oldPinned']),
  });
  const board = buildBoard({ rows, now: NOW, t });
  const byKey = Object.fromEntries(board.map(column => [column.key, column]));
  assert.deepEqual(byKey.needs.rows.map(row => row.id), ['needs']);
  assert.deepEqual(byKey.active.rows.map(row => row.id).sort(), ['agent', 'running']);
  assert.deepEqual(byKey.today.rows.map(row => row.id), ['today']);
  assert.deepEqual(byKey.earlier.rows.map(row => row.id), ['oldPinned', 'old']);
  assert.deepEqual(byKey.earlier.pinned.map(row => row.id), ['oldPinned']);
  assert.equal(byKey.earlier.rest, 1);
});

test('buildStream hides attention rows and groups the rest by day', () => {
  const statuses = new Map([['needs', { pendingInteraction: {} }]]);
  const rows = rowsOf([
    session('needs'),
    session('today'),
    session('yesterday', { updatedAt: NOW - DAY }),
    session('older', { updatedAt: NOW - 10 * DAY }),
  ], { statuses });
  const focus = buildAttention(rows);
  const sections = buildStream({ rows, focus, groupBy: TIMELINE_GROUP, now: NOW, t, workspaceItems: [] });
  assert.deepEqual(sections.map(section => section.key), ['day:today', 'day:yesterday', 'day:earlier']);
  assert.deepEqual(sections.flatMap(section => section.rows.map(row => row.id)).sort(), ['older', 'today', 'yesterday']);
});

test('buildStream duplicates multi-tag rows and keeps untagged last', () => {
  const rows = rowsOf([session('both'), session('none')], { tags: { both: ['a', 'b'] } });
  const sections = buildStream({ rows, focus: buildAttention(rows), groupBy: TAG_GROUP, now: NOW, t, workspaceItems: [] });
  assert.deepEqual(sections.map(section => section.key), ['tag:a', 'tag:b', UNTAGGED_SECTION]);
  assert.equal(sections[0].rows[0].id, 'both');
  assert.equal(sections[1].rows[0].id, 'both');
  assert.equal(sections[2].rows[0].id, 'none');
});

test('buildStream groups by workspace order and falls back to no workspace', () => {
  const first = { workspaceId: 'w1', title: 'First', path: '/ws/first' };
  const second = { workspaceId: 'w2', title: '', path: '/ws/second' };
  const byWorkspace = new Map([['a', first], ['b', second]]);
  const rows = rowsOf([session('a'), session('b'), session('c')], { workspaceBySession: byWorkspace });
  const sections = buildStream({
    rows, focus: buildAttention(rows), groupBy: WORKSPACE_GROUP, now: NOW, t,
    workspaceItems: [first, second],
  });
  assert.deepEqual(sections.map(section => section.key), ['workspace:w1', 'workspace:w2', NO_WORKSPACE_SECTION]);
  assert.equal(sections[1].title, 'second');
  assert.equal(sections[1].path, '/ws/second');
  assert.deepEqual(sections[2].rows.map(row => row.id), ['c']);
});

test('buildStream with no grouping returns one flat section', () => {
  const rows = rowsOf([session('a'), session('b')]);
  const sections = buildStream({ rows, focus: buildAttention(rows), groupBy: FLAT_GROUP, now: NOW, t, workspaceItems: [] });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].key, 'all');
  assert.deepEqual(sections[0].rows.map(row => row.id), ['a', 'b']);
});

test('sessionHint prefers the workspace title, then its basename, then the cwd', () => {
  assert.equal(sessionHint({ workspace: { title: 'WS', path: '/ws' }, cwd: '/x' }), 'WS');
  assert.equal(sessionHint({ workspace: { path: '/ws' }, cwd: '/x' }), 'ws');
  assert.equal(sessionHint({ workspace: null, cwd: '/Users/me/x' }), '~/x');
  assert.equal(displayPath('/home/me/x'), '~/x');
});

test('selectSessions excludes blank and subagent rows', () => {
  const list = {
    ids: ['main', 'blank', 'sub'],
    byId: {
      main: { id: 'main' },
      blank: { id: 'blank', blank: true },
      sub: { id: 'sub', origin: 'subagent' },
    },
  };
  assert.deepEqual(selectSessions(list).map(row => row.id), ['main']);
  assert.deepEqual(selectSessions(undefined), []);
});

test('tagActivityItems returns one normalized inactive item per tag', () => {
  assert.deepEqual(tagActivityItems(undefined), []);
  assert.deepEqual(tagActivityItems([]), []);
  assert.deepEqual(tagActivityItems(['Review', 'bug']), [
    { id: 'Review', status: 'inactive', text: '#Review', time: null },
    { id: 'bug', status: 'inactive', text: '#bug', time: null },
  ]);
  assert.deepEqual(tagActivityItems(['multi word']), [
    { id: 'multi-word', status: 'inactive', text: '#multi-word', time: null },
  ]);
});

test('tagActivityItems normalizes, trims and dedupes like the shared document', () => {
  assert.deepEqual(tagActivityItems([' Review ', '#review', '', '   ', 'Bug']), [
    { id: 'Review', status: 'inactive', text: '#Review', time: null },
    { id: 'Bug', status: 'inactive', text: '#Bug', time: null },
  ]);
});

test('countTaggedRoots counts root Sessions with at least one tag', () => {
  const list = {
    ids: ['tagged', 'multi', 'plain', 'blank', 'sub', 'missing'],
    byId: {
      tagged: { id: 'tagged' },
      multi: { id: 'multi' },
      plain: { id: 'plain' },
      blank: { id: 'blank', blank: true },
      sub: { id: 'sub', origin: 'subagent' },
    },
  };
  const tags = {
    tagged: ['Review'],
    multi: ['a', 'b'],
    plain: [],
    blank: ['x'],
    sub: ['x'],
    missing: ['x'],
  };
  // Duplicate tags never count a Session twice; blank/subagent/missing rows never count.
  assert.equal(countTaggedRoots(list, tags), 2);
  assert.equal(countTaggedRoots(list, { tagged: ['Review', 'review'] }), 1);
  assert.equal(countTaggedRoots(list, { tagged: ['  ', ''] }), 0);
  assert.equal(countTaggedRoots(list, {}), 0);
  assert.equal(countTaggedRoots(list, undefined), 0);
  assert.equal(countTaggedRoots(undefined, tags), 0);
});

test('synthetic sections cannot collide with real tag or workspace keys', () => {
  const tagData = rowsOf([session('untagged-tag'), session('plain')], {
    tags: { 'untagged-tag': ['untagged'] },
  });
  const tagSections = buildStream({
    rows: tagData, focus: buildAttention(tagData), groupBy: TAG_GROUP, now: NOW, t, workspaceItems: [],
  });
  const tagKeys = tagSections.map(section => section.key);
  assert.deepEqual(tagKeys, [tagSectionKey('untagged'), UNTAGGED_SECTION]);
  assert.equal(new Set(tagKeys).size, tagKeys.length);

  const noneWorkspace = { workspaceId: 'none', title: 'None Workspace', path: '/ws/none' };
  const workspaceData = rowsOf([session('in-none'), session('loose')], {
    workspaceBySession: new Map([['in-none', noneWorkspace]]),
  });
  const workspaceSections = buildStream({
    rows: workspaceData, focus: buildAttention(workspaceData), groupBy: WORKSPACE_GROUP, now: NOW, t,
    workspaceItems: [noneWorkspace],
  });
  const workspaceKeys = workspaceSections.map(section => section.key);
  assert.deepEqual(workspaceKeys, [workspaceSectionKey('none'), NO_WORKSPACE_SECTION]);
  assert.equal(new Set(workspaceKeys).size, workspaceKeys.length);
});

test('workspaceLabel is the single workspace display rule', () => {
  assert.equal(workspaceLabel({ title: 'WS', path: '/ws' }), 'WS');
  assert.equal(workspaceLabel({ path: '/ws' }), 'ws');
  assert.equal(workspaceLabel(undefined), '');
});
