/**
 * Host service contract: the bridge depends on DSH 0.3 shapes only.
 *
 * `lib/host/server.js` reaches for `modelController.catalog`,
 * `subagents.listDescendants`, `sessionController.events` and
 * `sessionStatus.follow`/`mark`. The pre-0.3 shims (`sessionController.modelCatalog`,
 * `subagents.listChildren`, `sessionController.page`) were removed; these tests
 * pin their absence so a future change cannot silently reintroduce them.
 *
 * The shared fixture in `./helpers/attach-host.mjs` is the default and models
 * only the 0.3 shapes, so this file doubles as the regression guard for both the
 * fixture and the routes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createHostFixture, withAttachHost } from './helpers/attach-host.mjs';

test('default Host fixture exposes only DSH 0.3 service shapes', () => {
  const { ctx, services } = createHostFixture();

  // 0.3 reads the deployment catalog from `modelController.catalog`.
  assert.equal(typeof services.modelController.catalog, 'function');

  // 0.3 lists subagent trees through `subagents.listDescendants`.
  assert.equal(typeof services.subagents.listDescendants, 'function');
  assert.equal(services.subagents.listChildren, undefined);

  // The fixture keeps `sessionController` on the Cordis context (as Host code
  // reads it); accept a services entry too, but resolve exactly one so a
  // legacy shim added back at either location is caught below.
  const sessionController = services.sessionController ?? ctx.sessionController;
  assert.equal(typeof sessionController, 'object');
  assert.equal(typeof sessionController.events, 'function');
  assert.equal(sessionController.modelCatalog, undefined);
  assert.equal(sessionController.page, undefined);

  // Reading state is owned by the Host `sessionStatus` service.
  assert.equal(typeof services.sessionStatus.follow, 'function');
  assert.equal(typeof services.sessionStatus.mark, 'function');
});

test('the default fixture serves the 0.3-only routes end to end', async () => {
  await withAttachHost(async ({ client, calls, state }) => {
    // Give the summary a running child so label lookup actually exercises
    // `listDescendants` rather than falling back to session titles.
    state.sessionItems.push({
      sessionId: 'child-1',
      parentSessionId: 's1',
      origin: 'subagent',
      running: true,
      projections: { values: { title: 'Long task prompt' } },
    });

    const catalog = await client.request('model.catalog');
    assert.equal(catalog.groups[0].models[0].id, 'm');
    assert.equal(catalog.capabilities.defaultWritable, true);

    const summary = await client.request('subagent.summary', { sessionId: 's1' });
    assert.equal(summary.supported, true);
    assert.equal(summary.total, 2);
    assert.equal(summary.running, 1);
    assert.equal(summary.active[0].label, 'Reviewer');

    const children = await client.request('subagent.children', { sessionId: 's1' });
    assert.equal(children.supported, true);
    assert.deepEqual(children.items.map((item) => item.id), ['child-1']);
    assert.equal(children.items[0].label, 'Reviewer');
    assert.equal(children.items[0].parentActive, true);

    const list = await client.request('session.list');
    assert.equal(list.items.length, 3);

    const opened = await client.request('session.open', { sessionId: 's1' });
    assert.equal(opened.applied, true);
    const history = await client.request('history.events', { beforeSeq: 1 });
    assert.deepEqual(history.records, []);
    assert.equal(history.beforeSeq, 1);
    assert.equal(history.hasMore, false);

    const called = calls.map((call) => call[0]);
    assert.ok(called.includes('model.catalog'), 'model.catalog must read modelController.catalog');
    assert.ok(called.includes('subagents.listDescendants'), 'subagent routes must read listDescendants');
    assert.ok(called.includes('session.events'), 'history.events must read sessionController.events');
    assert.equal(called.includes('session.modelCatalog'), false, 'pre-0.3 sessionController.modelCatalog was used');
    assert.equal(called.includes('subagents.listChildren'), false, 'pre-0.3 subagents.listChildren was used');
    assert.equal(called.includes('session.page'), false, 'pre-0.3 sessionController.page was used');
  });
});
