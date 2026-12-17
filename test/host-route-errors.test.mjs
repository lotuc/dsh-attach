import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { expectRouteError, withAttachHost } from './helpers/attach-host.mjs';

test('workspace and preset discovery degrades when optional services are absent', async () => {
  await withAttachHost(async ({ client, services, state }) => {
    assert.deepEqual(await client.request('workspace.list'), {
      items: [{ workspaceId: 'w1', title: 'Work', path: '/work', sessionIds: ['s1'] }],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    });

    state.workspaceBaseline = null;
    assert.deepEqual(await client.request('workspace.list'), {
      items: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    });

    state.workspaceFollowError = new Error('workspace view failed');
    assert.deepEqual(await client.request('workspace.list'), {
      items: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    });
    state.workspaceFollowError = null;
    state.workspaceBaseline = {
      items: [{ workspaceId: 'w1', title: 'Work', path: '/work', sessionIds: ['s1'] }],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    };

    const workspace = services.workspaceController;
    delete services.workspaceController;
    assert.deepEqual(await client.request('workspace.list'), {
      items: [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
    });
    await expectRouteError(client.request('session.archive', { sessionId: 's1' }), 'session/archive-unavailable');
    await expectRouteError(client.request('session.unarchive', { sessionId: 's1' }), 'session/archive-unavailable');
    await expectRouteError(client.request('session.pin', { sessionId: 's1' }), 'session/pin-unavailable');
    await expectRouteError(client.request('session.unpin', { sessionId: 's1' }), 'session/pin-unavailable');
    services.workspaceController = workspace;

    const described = await client.request('host.describe');
    for (const capability of ['session.archive', 'session.pin', 'session.presets', 'session.fork']) {
      assert.ok(described.host.capabilities.includes(capability), capability);
    }

    assert.deepEqual(await client.request('session.presets'), {
      supported: true,
      defaultId: 'standard',
      presets: [
        { id: 'standard', name: 'Standard mode', description: 'General work', isDefault: true },
        { id: 'minimal', name: null, description: 'Minimal mode', isDefault: false },
        { id: 'broken', name: 'Broken', description: null, isDefault: false, broken: 'missing service' },
      ],
    });

    const presets = services.agentPresets;
    services.agentPresets = { list: async () => state.presets };
    assert.deepEqual(await client.request('session.presets'), { supported: false, presets: [] });

    services.agentPresets = {
      async remoteExportList() {
        throw new Error('registry unavailable');
      },
    };
    await expectRouteError(
      client.request('session.presets'),
      'attach/presets-unavailable',
      /cannot read the agent-preset catalog: registry unavailable/u,
    );

    delete services.agentPresets;
    assert.deepEqual(await client.request('session.presets'), { supported: false, presets: [] });
    services.agentPresets = presets;
  });
});

test('permission.catalog reads the 0.3 preset catalog and degrades without the service', async () => {
  await withAttachHost(async ({ client, services, state, calls }) => {
    assert.deepEqual(await client.request('permission.catalog'), {
      supported: true,
      catalog: state.permissionCatalog,
    });
    assert.ok(calls.some((call) => call[0] === 'permissionPresets.catalog'));

    const presets = services.permissionPresets;
    delete services.permissionPresets;
    assert.deepEqual(await client.request('permission.catalog'), { supported: false });
    services.permissionPresets = presets;
  });
});

test('permission catalog changes are broadcast to connected terminals', async () => {
  await withAttachHost(async ({ client, listeners }) => {
    const emit = listeners.get('permission-presets/catalog-changed');
    assert.equal(typeof emit, 'function', 'the server subscribes to permission-presets/catalog-changed');
    const changed = once(client, 'permission-catalog-changed');
    emit();
    await changed;
  });
});

test('fork, archive, pin and preset routes target the followed session', async () => {
  await withAttachHost(async ({ client, server, services, calls }) => {
    await client.request('session.open', { sessionId: 's1' });

    assert.deepEqual(await client.request('session.fork', { atSeq: 0, allowMigration: true }), {
      sessionId: 'fork-1',
    });
    assert.deepEqual(calls.filter((call) => call[0] === 'session.fork').at(-1)[1], {
      sessionId: 's1',
      atSeq: 0,
      allowMigration: true,
    });
    await client.request('session.fork', { sessionId: 's2' });
    assert.deepEqual(calls.filter((call) => call[0] === 'session.fork').at(-1)[1], { sessionId: 's2' });
    await expectRouteError(client.request('session.fork', { sessionId: 's1', atSeq: -1 }), 'attach/bad-request');
    await expectRouteError(client.request('session.fork', { sessionId: 's1', atSeq: 1.5 }), 'attach/bad-request');

    assert.deepEqual(await client.request('session.archive', { sessionId: 's1', stopActivity: true }), {
      archivedSessionIds: ['s1'],
    });
    assert.deepEqual(calls.filter((call) => call[0] === 'workspace.archiveSession').at(-1)[1], {
      sessionId: 's1',
      stopActivity: true,
    });
    assert.deepEqual(await client.request('session.unarchive', { sessionId: 's1' }), { archivedSessionIds: [] });
    assert.deepEqual(await client.request('session.pin', { sessionId: 's1' }), { pinnedSessionIds: ['s1'] });
    assert.deepEqual(await client.request('session.unpin', { sessionId: 's1' }), { pinnedSessionIds: [] });
    assert.deepEqual(await client.request('session.archive', {}), { archivedSessionIds: ['s1'] });
    assert.deepEqual(await client.request('session.pin', {}), { pinnedSessionIds: ['s1'] });

    const fork = server.ctx.sessionController.fork;
    delete server.ctx.sessionController.fork;
    await expectRouteError(client.request('session.fork', {}), 'session/fork-unavailable');
    server.ctx.sessionController.fork = fork;

    const workspace = services.workspaceController;
    delete services.workspaceController;
    await expectRouteError(client.request('session.archive', {}), 'session/archive-unavailable');
    await expectRouteError(client.request('session.unarchive', {}), 'session/archive-unavailable');
    await expectRouteError(client.request('session.pin', {}), 'session/pin-unavailable');
    await expectRouteError(client.request('session.unpin', {}), 'session/pin-unavailable');
    services.workspaceController = workspace;

    await client.request('session.close');
    await expectRouteError(client.request('session.fork', {}), 'attach/bad-request', /sessionId is required/u);
    await expectRouteError(client.request('session.archive', {}), 'attach/bad-request', /sessionId is required/u);
    await expectRouteError(client.request('session.pin', {}), 'attach/bad-request', /sessionId is required/u);
  });
});

test('subagent catalog routes summarize, list and degrade', async () => {
  await withAttachHost(async ({ client, server, services, state, calls }) => {
    await expectRouteError(client.request('subagent.summary', {}), 'attach/bad-request', /sessionId is required/u);
    state.sessionItems = [
      { sessionId: 's1', running: true, projections: { values: { title: 'Root' } } },
      {
        sessionId: 'child-1',
        parentSessionId: 's1',
        origin: 'subagent',
        running: true,
        projections: { values: { title: 'Long task prompt' } },
      },
      {
        sessionId: 'child-2',
        parentSessionId: 's1',
        origin: 'subagent',
        running: false,
        projections: { values: { title: 'Idle child' } },
      },
    ];
    const summary = await client.request('subagent.summary', { sessionId: 's1' });
    assert.equal(summary.supported, true);
    assert.equal(summary.total, 2);
    assert.equal(summary.running, 1);
    assert.deepEqual(summary.active, [
      { id: 'child-1', parentSessionId: 's1', title: 'Long task prompt', label: 'Reviewer' },
    ]);
    const catalogCalls = calls.filter((call) => call[0] === 'subagents.listDescendants').length;
    const cached = await client.request('subagent.summary', { sessionId: 's1' });
    assert.equal(cached.active[0].label, 'Reviewer');
    assert.equal(calls.filter((call) => call[0] === 'subagents.listDescendants').length, catalogCalls);

    state.sessionItems.push({
      sessionId: 'child-3',
      parentSessionId: 's1',
      origin: 'subagent',
      running: true,
      projections: { values: { title: 'Third child' } },
    });
    server.invalidateSessionListCache();
    const listDescendants = services.subagents.listDescendants;
    services.subagents.listDescendants = async () => {
      throw new Error('catalog unavailable');
    };
    const failedLabel = await client.request('subagent.summary', { sessionId: 's1' });
    assert.equal(failedLabel.active.find((item) => item.id === 'child-3').label, undefined);
    services.subagents.listDescendants = async () => [
      { kind: 'child', id: 'child-3', parentId: 's1', depth: 1, label: 'Late label' },
    ];
    const retried = await client.request('subagent.summary', { sessionId: 's1' });
    assert.equal(retried.active.find((item) => item.id === 'child-3').label, 'Late label');
    services.subagents.listDescendants = listDescendants;

    await expectRouteError(client.request('subagent.children', {}), 'attach/bad-request', /sessionId is required/u);
    const children = await client.request('subagent.children', { sessionId: 's1' });
    assert.equal(children.supported, true);
    assert.deepEqual(children.control, { continue: true, interrupt: true });
    assert.deepEqual(children.items.map((item) => item.id), ['child-1']);

    const runtime = services.subagents;
    delete services.subagents;
    assert.deepEqual(await client.request('subagent.children', { sessionId: 's1' }), {
      supported: false,
      items: [],
    });
    assert.deepEqual(await client.request('subagent.list', { sessionId: 's1' }), { supported: false, items: [] });
    services.subagents = runtime;

    services.subagents = {
      async listDescendants() {
        throw new Error('catalog failed');
      },
    };
    assert.deepEqual(await client.request('subagent.children', { sessionId: 's1' }), {
      supported: false,
      items: [],
    });

    services.subagents = {
      async listDescendants() {
        return [
          { kind: 'child', id: 'child-1', parentId: 's1', depth: 1, mode: 'continuable', activity: 'running' },
          { kind: 'link', id: 'link-1', parentId: 's1', depth: 1 },
          { kind: 'child', id: 'child-2', parentId: 'child-1', depth: 2, mode: 'one-shot', activity: 'inactive' },
        ];
      },
    };
    const listed = await client.request('subagent.list', { sessionId: 's1' });
    assert.equal(listed.supported, true);
    assert.deepEqual(listed.items.map((item) => item.id), ['child-1', 'child-2']);

    services.subagents = {
      async listDescendants() {
        throw new Error('lineage unavailable');
      },
    };
    assert.deepEqual(await client.request('subagent.list', { sessionId: 's1' }), { supported: false, items: [] });
  });
});

test('subagent continuation and interruption map runtime failures', async () => {
  await withAttachHost(async ({ client, services, state, calls }) => {
    await expectRouteError(client.request('subagent.continue', { childId: 'child-1', text: 'go' }), 'attach/no-session');
    await expectRouteError(client.request('subagent.interrupt', { childId: 'child-1' }), 'attach/no-session');
    await client.request('session.open', { sessionId: 's1' });

    const runtime = services.subagents;
    const originalPrompt = runtime.prompt;
    const originalInterruptByUser = runtime.interruptByUser;
    services.subagents = { ...runtime, prompt: undefined };
    assert.equal((await client.request('subagent.continue', { childId: 'child-1', text: 'go' })).supported, false);
    services.subagents = { ...runtime, interrupt: undefined, interruptByUser: undefined };
    assert.equal((await client.request('subagent.interrupt', { childId: 'child-1' })).supported, false);
    services.subagents = runtime;

    await expectRouteError(client.request('subagent.continue', { text: 'go' }), 'attach/bad-request', /childId/u);
    await expectRouteError(client.request('subagent.continue', { childId: 'child-1' }), 'attach/bad-request', /text/u);
    await expectRouteError(client.request('subagent.interrupt', {}), 'attach/bad-request', /childId/u);

    state.subagentRows = [{ kind: 'child', id: 'child-1', parentId: 's1', mode: 'one-shot', activity: 'inactive' }];
    await expectRouteError(
      client.request('subagent.continue', { childId: 'child-1', text: 'go' }),
      'subagent/not-resumable',
      /continuable/u,
    );

    // A cold direct parent no longer blocks continuation: the 0.3 manager
    // resumes the child under its live tree root.
    state.subagentRows = [{ kind: 'child', id: 'child-1', parentId: 'offline-parent', mode: 'continuable', activity: 'inactive' }];
    assert.deepEqual(await client.request('subagent.continue', { childId: 'child-1', text: 'resume' }), {
      supported: true,
      accepted: true,
      messageId: 'message-1',
    });

    state.subagentRows = [
      { kind: 'child', id: 'child-1', parentId: 's1', depth: 1, mode: 'continuable', activity: 'running' },
    ];
    const continued = await client.request('subagent.continue', {
      childId: 'child-1',
      text: ' keep going ',
      delivery: 'steer',
    });
    assert.deepEqual(continued, { supported: true, accepted: true, messageId: 'message-1' });
    const prompt = calls.filter((call) => call[0] === 'subagents.prompt').at(-1)[1];
    assert.equal('parentSessionId' in prompt, false, '0.3 prompt drops parentSessionId');
    assert.equal('mode' in prompt, false, '0.3 prompt drops mode');
    assert.equal(prompt.childSessionId, 'child-1');
    assert.equal(prompt.delivery, 'steer');
    assert.deepEqual(prompt.content, [{ type: 'text', text: 'keep going' }]);
    assert.equal(typeof prompt.requestId, 'string');
    assert.equal(typeof prompt.clientTimeZone, 'string');

    const RealDateTimeFormat = Intl.DateTimeFormat;
    Intl.DateTimeFormat = function unavailableClock() {
      throw new Error('clock unavailable');
    };
    try {
      assert.deepEqual(
        await client.request('subagent.continue', { childId: 'child-1', text: 'without a clock' }),
        { supported: true, accepted: true, messageId: 'message-1' },
      );
      const withoutZone = calls.filter((call) => call[0] === 'subagents.prompt').at(-1)[1];
      assert.equal('clientTimeZone' in withoutZone, false);
    } finally {
      Intl.DateTimeFormat = RealDateTimeFormat;
    }

    const codes = [
      ['UNAUTHORIZED', 'subagent/unauthorized', /does not authorize/u],
      ['NOT_RESUMABLE', 'subagent/not-resumable', /continuable/u],
      ['PARENT_UNAVAILABLE', 'subagent/parent-unavailable', /parent is not live/u],
      ['CANCELLED', 'gateway/cancelled', /cancelled/u],
      ['ACTIVATION_LIMIT_REACHED', 'subagent/delivery-unavailable', /cannot accept/u],
      ['DRAINING', 'subagent/delivery-unavailable', /cannot accept/u],
      ['custom-code', 'custom-code', /runtime failure/u],
      ['', 'subagent/continue-failed', /runtime failure/u],
    ];
    for (const [rawCode, expectedCode, message] of codes) {
      services.subagents.prompt = async () => {
        throw Object.assign(new Error('runtime failure'), { code: rawCode });
      };
      await expectRouteError(
        client.request('subagent.continue', { childId: 'child-1', text: 'again' }),
        expectedCode,
        message,
      );
    }
    services.subagents.prompt = originalPrompt;

    // Interrupt is the 0.3 user authority, addressed by child id only.
    const interrupted = await client.request('subagent.interrupt', { childId: 'child-1' });
    assert.deepEqual(interrupted, { supported: true, accepted: true });
    assert.deepEqual(calls.filter((call) => call[0] === 'subagents.interruptByUser').at(-1).slice(1), [
      'child-1',
    ]);
    assert.equal(calls.some((call) => call[0] === 'subagents.interrupt'), false, 'interruptByUser is preferred');

    // Without the Remote face, the trusted-host primitive is `interrupt` under
    // the user authority.
    const withoutRemote = { ...runtime, interruptByUser: undefined };
    services.subagents = withoutRemote;
    await client.request('subagent.interrupt', { childId: 'child-1' });
    assert.deepEqual(calls.filter((call) => call[0] === 'subagents.interrupt').at(-1).slice(1), [
      'child-1',
      { kind: 'user' },
    ]);
    services.subagents = runtime;

    services.subagents.interruptByUser = () => {
      throw Object.assign(new Error('not authorized'), { code: 'UNAUTHORIZED' });
    };
    await expectRouteError(
      client.request('subagent.interrupt', { childId: 'child-1' }),
      'subagent/unauthorized',
      /does not authorize/u,
    );

    services.subagents.interruptByUser = () => {
      throw Object.assign(new Error('stop failed'), { code: 'CANCELLED' });
    };
    await expectRouteError(client.request('subagent.interrupt', { childId: 'child-1' }), 'gateway/cancelled');
    services.subagents.interruptByUser = originalInterruptByUser;

    // Interruption addresses the child id directly: an absent target is an
    // accepted no-op and no catalog lookup runs.
    state.subagentRows = [];
    assert.deepEqual(await client.request('subagent.interrupt', { childId: 'missing' }), {
      supported: true,
      accepted: true,
    });
    await expectRouteError(
      client.request('subagent.continue', { childId: 'missing', text: 'go' }),
      'attach/not-found',
    );

    // Continuation still needs descendant discovery; interruption does not.
    let catalogReads = 0;
    services.subagents = {
      get listDescendants() {
        catalogReads += 1;
        return catalogReads === 1 ? async () => [] : undefined;
      },
      prompt: async () => ({ messageId: 'unused' }),
      interruptByUser: () => ({ accepted: true }),
    };
    catalogReads = 0;
    await expectRouteError(
      client.request('subagent.continue', { childId: 'child-1', text: 'go' }),
      'subagent/control-unavailable',
      /cannot enumerate subagent lineage/u,
    );
    assert.deepEqual(await client.request('subagent.interrupt', { childId: 'child-1' }), {
      supported: true,
      accepted: true,
    });

    catalogReads = 0;
    services.subagents = {
      get listDescendants() {
        catalogReads += 1;
        if (catalogReads === 1) return async () => [];
        return async () => {
          throw new Error('catalog down');
        };
      },
      prompt: async () => ({ messageId: 'unused' }),
      interruptByUser: () => ({ accepted: true }),
    };
    await expectRouteError(
      client.request('subagent.continue', { childId: 'child-1', text: 'go' }),
      'subagent/control-unavailable',
      /cannot read the subagent catalog/u,
    );

    services.subagents = { ...runtime, listDescendants: undefined };
    assert.equal((await client.request('subagent.continue', { childId: 'child-1', text: 'go' })).supported, false);
    assert.equal((await client.request('subagent.interrupt', { childId: 'child-1' })).supported, true);
  });
});

test('session tags degrade without the organizer and forward through its service', async () => {
  await withAttachHost(async ({ client, services }) => {
    assert.deepEqual(await client.request('session.tags', { sessionId: 's1', add: ['Review'] }), {
      supported: false,
      sessionId: 's1',
      tags: [],
    });

    const calls = [];
    services.sessionOrganizerTags = {
      async add(sessionId, tags) {
        calls.push({ sessionId, tags });
        return ['Review', 'nightly'];
      },
      async get() {
        return ['Review', 'nightly'];
      },
    };
    assert.deepEqual(await client.request('session.tags', { sessionId: 's1', add: [' Review ', 'nightly'] }), {
      supported: true,
      sessionId: 's1',
      tags: ['Review', 'nightly'],
      dropped: 0,
    });
    assert.deepEqual(calls, [{ sessionId: 's1', tags: ['Review', 'nightly'] }]);
    assert.deepEqual(await client.request('session.tags', { sessionId: 's1' }), {
      supported: true,
      sessionId: 's1',
      tags: ['Review', 'nightly'],
      dropped: 0,
    });

    services.sessionOrganizerTags.add = async () => ({ tags: ['Review', 'nightly'], dropped: 1 });
    assert.deepEqual(await client.request('session.tags', { sessionId: 's1', add: ['nightly'] }), {
      supported: true,
      sessionId: 's1',
      tags: ['Review', 'nightly'],
      dropped: 1,
    });

    const changes = [];
    services.sessionOrganizerTags.change = async (id, operation) => {
      changes.push({ id, operation });
      return { tags: [], dropped: 0 };
    };
    assert.deepEqual(await client.request('session.tags', { sessionId: 's1', set: [] }), {
      supported: true,
      sessionId: 's1',
      tags: [],
      dropped: 0,
    });
    assert.deepEqual(changes, [{ id: 's1', operation: { set: [] } }]);

    const described = await client.request('host.describe');
    assert.equal(described.host.capabilities.includes('session.tags'), false);
  });
});
