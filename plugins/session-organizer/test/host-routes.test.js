import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { apply } from '../index.js';
import { PREFS_PATH, STATE_PATH, TAGS_PATH } from '../src/shared/routes.js';

function useHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-organizer-'));
  process.env.DSH_HOME = home;
  mkdirSync(join(home, 'session-organizer'), { recursive: true });
  t.after(() => { rmSync(home, { recursive: true, force: true }); });
  return home;
}

function harness() {
  const routes = new Map();
  const provided = new Map();
  const webCtx = {
    effect(fn) { fn(); return () => {}; },
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
  };
  const ctx = {
    inject(_names, callback) { callback(webCtx); return () => {}; },
    effect(fn) { return fn(); },
    reflect: { provide(name, value) { provided.set(name, value); return () => provided.delete(name); } },
  };
  apply(ctx);
  return { routes, provided };
}

function call(routes, path, method, body) {
  return new Promise((resolve, reject) => {
    const handler = routes.get(path)?.handler;
    if (handler === undefined) {
      reject(new Error(`route ${path} missing`));
      return;
    }
    const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
    const request = {
      method,
      headers: {},
      async *[Symbol.asyncIterator]() {
        if (text !== '') yield Buffer.from(text, 'utf8');
      },
    };
    let status = 0;
    const response = {
      writeHead(code) { status = code; return this; },
      end(text) { resolve({ status, body: text === undefined || text === '' ? null : JSON.parse(text) }); },
    };
    handler(request, response).catch(reject);
  });
}

test('every organizer route requires authentication', async (t) => {
  useHome(t);
  const { routes } = harness();
  for (const path of [STATE_PATH, PREFS_PATH, TAGS_PATH]) {
    assert.equal(routes.get(path)?.auth, 'required', `${path} must declare auth`);
  }
});

test('state, prefs, tags and the service share one document', async (t) => {
  const home = useHome(t);
  const { routes, provided } = harness();

  const empty = await call(routes, STATE_PATH, 'GET');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.state.version, 2);

  const prefs = await call(routes, PREFS_PATH, 'PUT', {
    prefs: { archived: true, groupBy: 'tag', view: 'list' },
  });
  assert.equal(prefs.status, 200);
  assert.deepEqual(prefs.body.state.prefs, {
    archived: true,
    groupBy: 'tag',
    collapsed: ['day:earlier'],
    view: 'list',
  });

  const partial = await call(routes, PREFS_PATH, 'PUT', { prefs: { view: 'board' } });
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.body.state.prefs, {
    archived: true,
    groupBy: 'tag',
    collapsed: ['day:earlier'],
    view: 'board',
  });

  const tags = await call(routes, TAGS_PATH, 'POST', {
    sessionId: ' session-1 ',
    add: ['#Review', 'review', 'bug'],
  });
  assert.equal(tags.status, 200);
  assert.equal(tags.body.sessionId, 'session-1', 'the echo is trimmed');
  assert.deepEqual(tags.body.tags, ['Review', 'bug']);

  const after = await call(routes, STATE_PATH, 'GET');
  assert.deepEqual(after.body.state.tags, { 'session-1': ['Review', 'bug'] });

  const service = provided.get('sessionOrganizerTags');
  assert.deepEqual(await service.get('session-1'), ['Review', 'bug']);
  assert.deepEqual(await service.add('session-2', ['x']), { tags: ['x'], dropped: 0 });
  assert.deepEqual(await service.get('session-2'), ['x']);
  assert.deepEqual(await service.set('session-2', Array.from({ length: 13 }, (_, i) => `t${i}`)).then(r => r.dropped), 1);
  assert.deepEqual(await service.change('session-1', { set: [] }), { tags: [], dropped: 0 });
  assert.deepEqual(await service.get('session-1'), []);
  assert.ok(home.length > 0);
});

test('a session id over the shared limit is a 400', async (t) => {
  useHome(t);
  const { routes } = harness();
  const result = await call(routes, TAGS_PATH, 'POST', { sessionId: 'x'.repeat(201), add: ['a'] });
  assert.equal(result.status, 400);
});

test('change cannot override the target session', async (t) => {
  useHome(t);
  const { routes, provided } = harness();
  await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-a', add: ['a'] });
  await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-b', add: ['b'] });
  const service = provided.get('sessionOrganizerTags');

  assert.deepEqual(await service.change('session-a', { sessionId: 'session-b', set: [] }), { tags: [], dropped: 0 });
  assert.deepEqual(await service.get('session-a'), []);
  assert.deepEqual(await service.get('session-b'), ['b']);
});

test('malformed JSON is a 400', async (t) => {
  useHome(t);
  const { routes } = harness();

  const badTags = await call(routes, TAGS_PATH, 'POST', '{');
  assert.equal(badTags.status, 400);
  assert.equal(badTags.body.code, 'tags-failed');

  const badPrefs = await call(routes, PREFS_PATH, 'PUT', '{');
  assert.equal(badPrefs.status, 400);
  assert.equal(badPrefs.body.code, 'prefs-failed');
});

test('version-1 state is normalized on read', async (t) => {
  const home = useHome(t);
  writeFileSync(join(home, 'session-organizer', 'state.json'), JSON.stringify({
    version: 1,
    groups: [{ id: 'g1', path: '/tmp/x' }],
    prefs: { collapsed: ['other'] },
    tags: { 'session-1': ['Review'] },
  }));
  const { routes } = harness();

  const state = await call(routes, STATE_PATH, 'GET');
  assert.equal(state.status, 200);
  assert.equal(state.body.migrated, true);
  assert.equal(state.body.state.version, 2);
  assert.equal(Object.hasOwn(state.body.state, 'groups'), false);
  assert.deepEqual(state.body.state.tags, { 'session-1': ['Review'] });
  assert.equal(state.body.state.prefs.view, 'board');
});

test('a 13th tag is dropped and reported', async (t) => {
  useHome(t);
  const { routes } = harness();
  const many = Array.from({ length: 13 }, (_, index) => `tag-${index}`);
  const result = await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-1', add: many });
  assert.equal(result.status, 200);
  assert.equal(result.body.tags.length, 12);
  assert.equal(result.body.dropped, 1);
});

test('adding to an already full Session keeps 12 and reports the drop', async (t) => {
  useHome(t);
  const { routes } = harness();
  const full = Array.from({ length: 12 }, (_, index) => `tag-${index}`);
  const first = await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-1', add: full });
  assert.equal(first.body.tags.length, 12);
  assert.equal(first.body.dropped, 0);

  const extra = await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-1', add: ['overflow'] });
  assert.equal(extra.body.tags.length, 12);
  assert.equal(extra.body.tags.includes('overflow'), false);
  assert.equal(extra.body.dropped, 1);

  const after = await call(routes, STATE_PATH, 'GET');
  assert.equal(after.body.state.tags['session-1'].length, 12);
  assert.equal(after.body.state.tags['session-1'].includes('overflow'), false);
});

test('tag operations must be arrays', async (t) => {
  useHome(t);
  const { routes } = harness();
  await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-1', add: ['keep'] });

  for (const operation of [{ add: 'solo' }, { remove: 1 }, { set: 'x' }]) {
    const response = await call(routes, TAGS_PATH, 'POST', { sessionId: 'session-1', ...operation });
    assert.equal(response.status, 400);
  }
  const after = await call(routes, STATE_PATH, 'GET');
  assert.deepEqual(after.body.state.tags, { 'session-1': ['keep'] });
});

test('non-object state JSON is backed up', async (t) => {
  for (const raw of ['[]', 'null']) {
    const home = useHome(t);
    writeFileSync(join(home, 'session-organizer', 'state.json'), raw);
    const { routes } = harness();

    const state = await call(routes, STATE_PATH, 'GET');
    assert.equal(state.status, 200);
    assert.equal(state.body.state.version, 2);

    const files = readdirSync(join(home, 'session-organizer'));
    assert.ok(files.some(name => name.startsWith('state.json.bad-')), `${raw} is preserved`);
    assert.equal(files.includes('state.json'), false);
  }
});

test('a future state version is backed up instead of downgraded', async (t) => {
  const home = useHome(t);
  writeFileSync(join(home, 'session-organizer', 'state.json'), JSON.stringify({ version: 3, tags: {} }));
  const { routes } = harness();

  const state = await call(routes, STATE_PATH, 'GET');
  assert.equal(state.status, 200);
  assert.equal(state.body.state.version, 2);
  const files = readdirSync(join(home, 'session-organizer'));
  assert.ok(files.some(name => name.startsWith('state.json.bad-')));
  assert.equal(files.includes('state.json'), false);
});

test('a corrupt state file is backed up before starting empty', async (t) => {
  const home = useHome(t);
  writeFileSync(join(home, 'session-organizer', 'state.json'), '{not json');
  const { routes } = harness();

  const state = await call(routes, STATE_PATH, 'GET');
  assert.equal(state.status, 200);
  assert.equal(state.body.state.version, 2);

  const files = readdirSync(join(home, 'session-organizer'));
  const backup = files.find(name => name.startsWith('state.json.bad-'));
  assert.ok(backup !== undefined, 'the corrupt file is preserved');
  assert.equal(readFileSync(join(home, 'session-organizer', backup), 'utf8'), '{not json');
  assert.equal(files.includes('state.json'), false);
});
