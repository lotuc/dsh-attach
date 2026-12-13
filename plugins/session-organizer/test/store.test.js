import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrganizerStore } from '../src/client/store.js';
import { PREFS_PATH, STATE_PATH, TAGS_PATH } from '../src/shared/routes.js';

const STATE_URL = STATE_PATH;
const PREFS_URL = PREFS_PATH;
const TAGS_URL = TAGS_PATH;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fakeFetch(handlers) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    const handler = handlers[url];
    if (handler === undefined) return json({}, 404);
    return handler(options, calls);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const stateOf = (prefs = {}, tags = {}) => ({ body: { state: { version: 2, tags, prefs, updatedAt: 1 } } });

test('a failed load blocks tag writes and keeps local view prefs', async () => {
  const fetchImpl = fakeFetch({ [STATE_URL]: () => json({}, 503) });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });

  await store.load();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.writable, false);
  assert.equal(snapshot.loadError, 'unreachable');
  assert.deepEqual(snapshot.state.prefs, {
    archived: false,
    groupBy: 'day',
    collapsed: ['day:earlier'],
    view: 'board',
  });

  store.savePrefs({ ...snapshot.state.prefs, archived: true });
  await store.flushPrefs();
  await delay(10);
  assert.equal(fetchImpl.calls.length, 1, 'only the failed GET was attempted');
  assert.equal(store.getSnapshot().state.prefs.archived, true, 'local prefs stay usable');
  await assert.rejects(store.changeTags('session-1', { add: ['x'] }), /read-only/);
  assert.equal(fetchImpl.calls.length, 1, 'the tag write never reached the Host');
});

test('a legacy load repairs preferences through the prefs endpoint', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json({ state: { version: 1, prefs: {} }, migrated: true }),
    [PREFS_URL]: () => json({ state: {} }),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });

  await store.load();
  await store.flushPrefs();
  await delay(10);

  const puts = fetchImpl.calls.filter(call => call.url === PREFS_URL);
  assert.ok(puts.length >= 1);
  const body = JSON.parse(puts.at(-1).options.body);
  assert.equal(body.prefs.view, 'board');
  assert.deepEqual(body.prefs.collapsed, ['day:earlier']);
  assert.equal(store.getSnapshot().writable, true);
});

test('preference writes are debounced and last-write-wins', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({ groupBy: 'day' }).body),
    [PREFS_URL]: () => json({ state: {} }),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 5 });
  await store.load();
  const before = fetchImpl.calls.filter(call => call.url === PREFS_URL).length;

  const prefs = store.getSnapshot().state.prefs;
  store.savePrefs({ ...prefs, groupBy: 'tag' });
  store.savePrefs({ ...prefs, groupBy: 'workspace' });
  await delay(30);

  const puts = fetchImpl.calls.filter(call => call.url === PREFS_URL);
  assert.equal(puts.length - before, 1);
  assert.equal(JSON.parse(puts.at(-1).options.body).prefs.groupBy, 'workspace');
});

test('changeTags publishes the Host tags and posts the operation', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({}, { 'session-1': ['old'] }).body),
    [TAGS_URL]: () => json({ sessionId: 'session-1', tags: ['old', 'new'], dropped: 0 }),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();

  const result = await store.changeTags('session-1', { add: ['new'] });
  assert.deepEqual(result, { tags: ['old', 'new'], dropped: 0 });
  assert.deepEqual(store.getSnapshot().state.tags, { 'session-1': ['old', 'new'] });

  const post = fetchImpl.calls.find(call => call.url === TAGS_URL);
  assert.deepEqual(JSON.parse(post.options.body), { sessionId: 'session-1', add: ['new'] });
});

test('changeTags surfaces the Host dropped count', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({}, {}).body),
    [TAGS_URL]: () => json({ sessionId: 'session-1', tags: ['a'], dropped: 1 }),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();

  const result = await store.changeTags('session-1', { add: ['b'] });
  assert.deepEqual(result, { tags: ['a'], dropped: 1 });
});

test('changeTags surfaces the Host error message', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({}, {}).body),
    [TAGS_URL]: () => json({ message: 'sessionId is required' }, 400),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();

  await assert.rejects(store.changeTags('session-1', { add: ['x'] }), /sessionId is required/);
});

test('a tags response without tags keeps the previous list', async () => {
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({}, { 'session-1': ['keep'] }).body),
    [TAGS_URL]: () => json({}),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();

  await assert.rejects(store.changeTags('session-1', { add: ['x'] }), /no tags/);
  assert.deepEqual(store.getSnapshot().state.tags, { 'session-1': ['keep'] });
});

test('refreshTags replaces tags without clobbering a local preference edit', async () => {
  let calls = 0;
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => {
      calls += 1;
      if (calls === 1) return json(stateOf({ groupBy: 'tag' }, { 'session-1': ['old'] }).body);
      return json(stateOf({ groupBy: 'day' }, { 'session-1': ['old', 'new'] }).body);
    },
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();

  store.savePrefs({ ...store.getSnapshot().state.prefs, groupBy: 'workspace' });
  await store.refreshTags();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.state.prefs.groupBy, 'workspace');
  assert.deepEqual(snapshot.state.tags, { 'session-1': ['old', 'new'] });
});

test('a 200 without state stays read-only', async () => {
  const fetchImpl = fakeFetch({ [STATE_URL]: () => json({}) });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();
  assert.equal(store.getSnapshot().writable, false);
  assert.equal(store.getSnapshot().loadError, 'unreachable');
});

test('a state-less refresh keeps the tags on screen', async () => {
  let first = true;
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => {
      if (first) { first = false; return json(stateOf({}, { 'session-1': ['old'] }).body); }
      return json({});
    },
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();
  await store.refreshTags();
  assert.deepEqual(store.getSnapshot().state.tags, { 'session-1': ['old'] });
});

test('a tag refresh waits for a pending write', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let serverTags = {};
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => json(stateOf({}, serverTags).body),
    [TAGS_URL]: async () => {
      await gate;
      serverTags = { 'session-1': ['new'] };
      return json({ tags: ['new'], dropped: 0 });
    },
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });
  await store.load();
  const stateCalls = fetchImpl.calls.filter(call => call.url === STATE_URL).length;

  const write = store.changeTags('session-1', { add: ['new'] });
  const refresh = store.refreshTags();
  await delay(5);
  assert.equal(fetchImpl.calls.filter(call => call.url === STATE_URL).length, stateCalls, 'refresh is queued');

  release();
  await write;
  await refresh;
  assert.deepEqual(store.getSnapshot().state.tags, { 'session-1': ['new'] });
});

test('a successful refresh recovers a failed load', async () => {
  let stateCalls = 0;
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => {
      stateCalls += 1;
      return stateCalls === 1
        ? json({}, 503)
        : json(stateOf({}, { 'session-1': ['keep'] }).body);
    },
    [TAGS_URL]: () => json({ sessionId: 'session-1', tags: ['keep', 'new'], dropped: 0 }),
    [PREFS_URL]: () => json({ prefs: {} }),
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });

  await store.load();
  assert.equal(store.getSnapshot().writable, false);
  store.savePrefs({ ...store.getSnapshot().state.prefs, archived: true, groupBy: 'tag' });
  assert.equal(store.getSnapshot().state.prefs.archived, true);

  await store.refreshTags();
  assert.equal(store.getSnapshot().writable, true);
  assert.equal(store.getSnapshot().loadError, null);
  assert.deepEqual(store.getSnapshot().state.tags, { 'session-1': ['keep'] });
  assert.equal(store.getSnapshot().state.prefs.archived, true, 'local prefs survive recovery');
  assert.equal(store.getSnapshot().state.prefs.groupBy, 'tag');
  await store.flushPrefs();

  const result = await store.changeTags('session-1', { add: ['new'] });
  assert.deepEqual(result, { tags: ['keep', 'new'], dropped: 0 });
});

test('a retry after a failed load becomes writable', async () => {
  let attempts = 0;
  const fetchImpl = fakeFetch({
    [STATE_URL]: () => {
      attempts += 1;
      return attempts === 1 ? json({}, 503) : json(stateOf().body);
    },
  });
  const store = createOrganizerStore({ fetchImpl, debounceMs: 0 });

  await store.load();
  assert.equal(store.getSnapshot().writable, false);
  await store.load();
  assert.equal(store.getSnapshot().writable, true);
  assert.equal(store.getSnapshot().loadError, null);
});
