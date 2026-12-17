import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { AcpServer, applyAcpEnvDefaults, runAcp, runAcpCli } from '../lib/client/acp.js';
import {
  AcpError,
  modelStateFromCatalog,
  negotiateProtocolVersion,
  permissionOptionsFor,
  permissionOutcomeOf,
  promptFromContent,
  rememberToolCall,
  sessionUpdatesFromSnapshot,
  toolKindOf,
  toolResultUpdateOf,
} from '../lib/client/acp-protocol.js';
import { VERSION } from '../lib/shared/version.js';

/** Multiplexed reader for the server's NDJSON output. */
class FrameReader {
  #notifications = [];
  #notificationWaiters = [];
  #notificationTaps = new Set();
  #responses = new Map();
  #responseWaiters = new Map();
  #buffer = '';

  constructor(stream) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => this.#push(String(chunk)));
  }

  #push(chunk) {
    this.#buffer += chunk;
    let index = this.#buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + 1);
      index = this.#buffer.indexOf('\n');
      if (line.trim() === '') continue;
      this.#dispatch(JSON.parse(line));
    }
  }

  #dispatch(frame) {
    const isResponse = frame.method === undefined
      && frame.id !== null
      && frame.id !== undefined
      && (Object.hasOwn(frame, 'result') || Object.hasOwn(frame, 'error'));
    if (isResponse) {
      const key = String(frame.id);
      const waiter = this.#responseWaiters.get(key);
      if (waiter === undefined) {
        this.#responses.set(key, frame);
        return;
      }
      this.#responseWaiters.delete(key);
      clearTimeout(waiter.timer);
      waiter.resolve({ frames: waiter.frames, response: frame });
      return;
    }
    for (const tap of this.#notificationTaps) tap(frame);
    const waiter = this.#notificationWaiters.shift();
    if (waiter === undefined) {
      this.#notifications.push(frame);
      return;
    }
    clearTimeout(waiter.timer);
    waiter.resolve(frame);
  }

  next(timeoutMs = 2_000) {
    if (this.#notifications.length > 0) return Promise.resolve(this.#notifications.shift());
    return new Promise((resolve, reject) => {
      const entry = { resolve, timer: null };
      entry.timer = setTimeout(() => {
        const index = this.#notificationWaiters.indexOf(entry);
        if (index >= 0) this.#notificationWaiters.splice(index, 1);
        reject(new Error('timed out waiting for an ACP frame'));
      }, timeoutMs);
      entry.timer.unref?.();
      this.#notificationWaiters.push(entry);
    });
  }

  untilResponse(id, timeoutMs = 2_000) {
    const key = String(id);
    const known = this.#responses.get(key);
    if (known !== undefined) {
      this.#responses.delete(key);
      return Promise.resolve({ frames: [], response: known });
    }
    return new Promise((resolve, reject) => {
      const frames = [];
      const tap = (frame) => frames.push(frame);
      this.#notificationTaps.add(tap);
      const entry = {
        frames,
        timer: null,
        resolve: (value) => {
          this.#notificationTaps.delete(tap);
          resolve(value);
        },
      };
      entry.timer = setTimeout(() => {
        this.#responseWaiters.delete(key);
        this.#notificationTaps.delete(tap);
        reject(new Error(`timed out waiting for response ${key}`));
      }, timeoutMs);
      entry.timer.unref?.();
      this.#responseWaiters.set(key, entry);
    });
  }
}

function frameEvent(sessionId, type, data, extra = {}) {
  return {
    sessionId,
    frame: { type: 'event', event: { type, ...extra, data } },
  };
}

function streamChunk(sessionId, chunk) {
  return {
    sessionId,
    frame: {
      type: 'assistant-stream',
      frame: { type: 'chunk', turn: 1, step: 0, attemptId: 'a1', chunk },
    },
  };
}

function snapshotFrame(records = [], values = {}, cwd = undefined) {
  return {
    type: 'snapshot',
    records,
    projections: { values },
    ...(cwd === undefined ? {} : { header: { cwd } }),
  };
}

function makeClient({
  capabilities = [],
  handlers = {},
  defaultSessionId = 's1',
  snapshot = undefined,
} = {}) {
  const client = new EventEmitter();
  client.requests = [];
  client.closed = false;
  client.host = { capabilities };
  client.request = async (method, params = {}, options = {}) => {
    const entry = { method, params, options };
    client.requests.push(entry);
    client.emit('request', entry);
    if (Object.hasOwn(handlers, method)) return handlers[method](params, client, options);
    switch (method) {
      case 'session.create':
        return { sessionId: defaultSessionId };
      case 'session.open':
        client.emit('frame', {
          sessionId: params.sessionId,
          frame: snapshot ?? snapshotFrame(),
        });
        return { sessionId: params.sessionId, applied: true };
      case 'session.list':
        return { items: [] };
      case 'session.prompt':
        return { accepted: true };
      case 'interactive.ack':
        return { accepted: true };
      case 'session.close':
      case 'session.cancel':
      case 'approval.respond':
      case 'approval.allowSession':
      case 'question.cancel':
        return {};
      case 'session.selectModelOnly':
        return { selection: { provider: params.provider, model: params.model } };
      case 'commands.execute':
        return { executed: true };
      case 'sandbox.allowDir':
        return {
          supported: true,
          directory: params.directory,
          registered: true,
          pending: [],
        };
      case 'model.catalog':
        return { groups: [] };
      case 'permission.catalog':
        return {
          supported: true,
          catalog: {
            options: [
              { value: 'read-only', name: 'read-only', description: 'Read-only sandbox' },
              { value: 'workspace-write', name: 'workspace-write', description: 'Write inside the workspace' },
              { value: 'danger-full-access', name: 'danger-full-access', description: 'Full file access' },
              { value: 'auto', name: 'auto', description: 'Review each tool call' },
            ],
            defaultOptions: [
              { value: 'workspace-write', name: 'workspace-write', description: 'Write inside the workspace' },
              { value: 'danger-full-access', name: 'danger-full-access', description: 'Full file access' },
            ],
            defaultPreset: 'workspace-write',
          },
        };
      case 'subagent.summary':
        return { running: 0 };
      default:
        return {};
    }
  };
  client.close = () => {
    client.closed = true;
  };
  return client;
}

function waitForRequest(client, method) {
  return new Promise((resolve) => {
    const listener = (entry) => {
      if (entry.method !== method) return;
      client.off('request', listener);
      resolve(entry.params);
    };
    client.on('request', listener);
  });
}

function start({
  options = {},
  createClient = undefined,
  capabilities = [],
  handlers = {},
  snapshot = undefined,
  snapshotTimeoutMs = 1_000,
  maxLineBytes = undefined,
} = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const logs = [];
  const log = {
    path: null,
    event: (name, data = {}) => logs.push({ name, ...data }),
  };
  const created = [];
  const factory = async (context) => {
    const client = createClient === undefined
      ? makeClient({ capabilities, handlers, snapshot })
      : await createClient(context);
    created.push({ kind: context.kind, client });
    return client;
  };
  const server = new AcpServer({
    options: { waitSubagents: true, ...options },
    env: { DSH_HOME: '/nonexistent-dsh-home' },
    stdin,
    stdout,
    stderr,
    log,
    createClient: factory,
    snapshotTimeoutMs,
    subagentPollMs: 5,
    subagentGraceMs: 0,
    maxLineBytes,
    installSignals: false,
  });
  const run = server.run();
  let stderrText = '';
  stderr.setEncoding('utf8');
  stderr.on('data', (chunk) => {
    stderrText += chunk;
  });
  const reader = new FrameReader(stdout);
  let nextId = 1;
  const sessions = () => created.filter((entry) => entry.kind === 'session').map((entry) => entry.client);
  const control = () => created.filter((entry) => entry.kind === 'control').at(-1)?.client ?? null;
  const send = (value) => stdin.write(`${JSON.stringify(value)}\n`);
  const call = (method, params = {}) => {
    const id = nextId++;
    // Arm the response reader before writing so synchronous notification bursts
    // are captured with this response.
    const result = reader.untilResponse(id);
    send({ jsonrpc: '2.0', id, method, params });
    return { id, result };
  };
  return {
    stdin,
    stdout,
    stderr,
    logs,
    created,
    sessions,
    control,
    reader,
    run,
    send,
    call,
    stderrText: () => stderrText,
    async stop() {
      if (!stdin.writableEnded) stdin.end();
      return run;
    },
  };
}

test('initialize negotiates versions and rejects malformed JSON-RPC', async () => {
  const io = start();
  try {
    const { response: firstResponse } = await io.call('initialize', { protocolVersion: 1 }).result;
    assert.equal(firstResponse.error, undefined);
    const result = firstResponse.result;
    assert.equal(result.protocolVersion, 1);
    assert.deepEqual(result.agentCapabilities, {
      loadSession: true,
      promptCapabilities: { image: true, embeddedContext: true },
      sessionCapabilities: { list: {}, resume: {} },
    });
    assert.deepEqual(result.agentInfo, {
      name: 'dsh-attach',
      title: 'DeepSeek Harness (dsh-attach)',
      version: VERSION,
    });
    assert.deepEqual(result.authMethods, []);

    const { response: newer } = await io.call('initialize', { protocolVersion: 3 }).result;
    assert.equal(newer.result.protocolVersion, 1);
    const { response: missing } = await io.call('initialize', {}).result;
    assert.equal(missing.result.protocolVersion, 1);

    io.stdin.write('not valid json\n');
    const parseError = await io.reader.next();
    assert.equal(parseError.id, null);
    assert.equal(parseError.error.code, -32700);

    io.send({ jsonrpc: '1.0', id: 77, method: 'initialize' });
    const { response: invalid } = await io.reader.untilResponse(77);
    assert.equal(invalid.id, 77);
    assert.equal(invalid.error.code, -32600);

    io.send({ jsonrpc: '2.0', id: 78, method: 'nope' });
    const { response: unknown } = await io.reader.untilResponse(78);
    assert.equal(unknown.id, 78);
    assert.equal(unknown.error.code, -32601);

    io.send({ jsonrpc: '2.0', foo: 1 });
    const noMethod = await io.reader.next();
    assert.equal(noMethod.id, null);
    assert.equal(noMethod.error.code, -32600);

    io.send({ jsonrpc: '1.0', method: 'initialize' });
    const noIdVersion = await io.reader.next();
    assert.equal(noIdVersion.id, null);
    assert.equal(noIdVersion.error.code, -32600);
  } finally {
    await io.stop();
  }
});

test('session/new opens a dedicated client and returns modes and models', async () => {
  const catalog = {
    default: { provider: 'p', model: 'm1' },
    groups: [
      { id: 'p', models: [{ id: 'm1', name: 'Model One' }, { id: 'm2' }] },
      { id: 'q', models: [{ id: 'm3', description: 'third' }] },
    ],
  };
  const io = start({
    options: { permission: 'auto', model: 'q/m3' },
    capabilities: ['commands'],
    handlers: {
      'model.catalog': () => catalog,
    },
  });
  try {
    const { response } = await io.call('session/new', { cwd: '/work' }).result;
    assert.equal(response.error, undefined);
    assert.equal(response.result.sessionId, 's1');
    assert.deepEqual(response.result.modes.availableModes.map((mode) => mode.id), [
      'read-only',
      'workspace-write',
      'danger-full-access',
      'auto',
    ]);
    assert.equal(response.result.modes.currentModeId, 'auto');
    assert.equal(response.result.models.currentModelId, 'q/m3');
    assert.deepEqual(
      response.result.models.availableModels.map((model) => model.modelId),
      ['p/m1', 'p/m2', 'q/m3'],
    );

    const sessionClient = io.sessions()[0];
    assert.deepEqual(
      sessionClient.requests.map((entry) => entry.method),
      ['session.create', 'session.open', 'commands.execute', 'session.selectModelOnly'],
    );
    assert.deepEqual(sessionClient.requests[0].params, { cwd: '/work' });
    assert.deepEqual(sessionClient.requests[3].params, { provider: 'q', model: 'm3' });
    assert.equal(io.created.filter((entry) => entry.kind === 'control').length, 1);
  } finally {
    await io.stop();
  }
});

test('session/new returns without waiting for an initial snapshot', async () => {
  const io = start({
    createClient: async ({ kind }) => {
      if (kind === 'control') return makeClient();
      const client = makeClient();
      client.request = async (method, params = {}) => {
        client.requests.push({ method, params });
        if (method === 'session.create') return { sessionId: 's1' };
        if (method === 'session.open') return { sessionId: 's1', applied: true };
        return {};
      };
      return client;
    },
  });
  try {
    const { response } = await io.call('session/new', { cwd: '/work' }).result;
    assert.equal(response.error, undefined);
    assert.equal(response.result.sessionId, 's1');
    assert.equal(response.result.modes.currentModeId, 'workspace-write');
  } finally {
    await io.stop();
  }
});

test('session/new omits an absent cwd and warns about client mcpServers', async () => {
  const io = start();
  try {
    const { response } = await io.call('session/new', {
      mcpServers: [{ name: 'client-mcp', command: 'x' }],
    }).result;
    assert.equal(response.error, undefined);
    assert.deepEqual(io.sessions()[0].requests[0].params, {});
    assert.match(io.stderrText(), /client-supplied mcpServers are ignored/u);
    assert.equal(
      io.logs.some((entry) => entry.name === 'acp.mcp-servers-ignored' && entry.count === 1),
      true,
    );
  } finally {
    await io.stop();
  }
});

test('session/load replays snapshot history before returning', async () => {
  const records = [
    {
      seq: 1,
      type: 'event',
      event: {
        type: 'user/message',
        data: { message: { content: [{ type: 'text', text: 'please fix it' }] } },
      },
    },
    {
      seq: 2,
      type: 'event',
      event: {
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'on it' }] } },
      },
    },
    {
      seq: 3,
      type: 'event',
      event: {
        type: 'tool/call',
        data: { callId: 'c1', name: 'read', arguments: '{"path":"src/a.js","line":4}' },
      },
    },
    {
      seq: 4,
      type: 'event',
      event: {
        type: 'tool/result',
        data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'file body' }] } },
      },
    },
    {
      seq: 5,
      type: 'event',
      event: {
        type: 'assistant/message',
        surfaceOp: 'hidden',
        data: { message: { content: [{ type: 'text', text: 'hidden' }] } },
      },
    },
  ];
  const io = start({
    snapshot: snapshotFrame(records, { permissions: { currentValue: 'read-only' } }, '/work'),
    capabilities: ['commands'],
  });
  try {
    const { frames, response } = await io.call('session/load', {
      sessionId: 'old-1',
      cwd: '/work',
      mcpServers: [{ name: 'x' }],
    }).result;
    assert.equal(response.error, undefined);
    assert.equal(response.result.modes.currentModeId, 'read-only');
    const updates = frames.map((frame) => frame.params.update);
    assert.deepEqual(updates.map((update) => update.sessionUpdate), [
      'user_message_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update',
    ]);
    assert.equal(updates[0].content.text, 'please fix it');
    assert.equal(updates[1].content.text, 'on it');
    assert.equal(updates[2].toolCallId, 'c1');
    assert.equal(updates[2].kind, 'read');
    assert.deepEqual(updates[2].locations, [{ path: '/work/src/a.js', line: 4 }]);
    assert.equal(updates[3].status, 'completed');
    assert.equal(updates[3].rawOutput, 'file body');
    assert.match(io.stderrText(), /client-supplied mcpServers are ignored/u);
  } finally {
    await io.stop();
  }
});

test('session/resume opens the session without replaying history', async () => {
  const records = [{
    seq: 1,
    type: 'event',
    event: {
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: 'old answer' }] } },
    },
  }];
  const io = start({ snapshot: snapshotFrame(records, { permissions: { currentValue: 'workspace-write' } }) });
  try {
    const { frames, response } = await io.call('session/resume', { sessionId: 'old-2' }).result;
    assert.equal(response.error, undefined);
    assert.deepEqual(frames, []);
    assert.equal(response.result.modes.currentModeId, 'workspace-write');
    assert.equal(io.sessions()[0].requests[0].method, 'session.open');
  } finally {
    await io.stop();
  }
});

test('session/new accepts a client title and announces it', async () => {
  const io = start();
  try {
    const { response } = await io.call('session/new', {
      cwd: '/work',
      _meta: { title: 'Client named' },
    }).result;
    assert.equal(response.error, undefined);
    const sessionClient = io.sessions()[0];
    assert.ok(sessionClient.requests.some((entry) => entry.method === 'session.rename'
      && entry.params.title === 'Client named'));

    const update = await io.reader.next();
    assert.equal(update.method, 'session/update');
    assert.equal(update.params.sessionId, 's1');
    assert.deepEqual(update.params.update, { sessionUpdate: 'session_info_update', title: 'Client named' });
  } finally {
    await io.stop();
  }
});

test('a session title event is forwarded as session_info_update', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const sessionClient = io.sessions()[0];
    sessionClient.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event: { type: 'session/title', data: { title: 'Live title' } } },
    });

    const update = await io.reader.next();
    assert.equal(update.method, 'session/update');
    assert.deepEqual(update.params.update, { sessionUpdate: 'session_info_update', title: 'Live title' });
  } finally {
    await io.stop();
  }
});

test('session/load announces the stored title', async () => {
  const io = start({
    snapshot: snapshotFrame([
      { type: 'event', event: { type: 'session/title', data: { title: 'Stored title' } } },
    ]),
  });
  try {
    const { response } = await io.call('session/load', { sessionId: 's1' }).result;
    assert.equal(response.error, undefined);

    const update = await io.reader.next();
    assert.equal(update.method, 'session/update');
    assert.deepEqual(update.params.update, { sessionUpdate: 'session_info_update', title: 'Stored title' });
  } finally {
    await io.stop();
  }
});

test('session/list filters subagents and cwd and emits ISO timestamps', async () => {
  const items = [
    { sessionId: 'new', title: 'new', cwd: '/work', updatedAt: 3000, origin: 'user' },
    { sessionId: 'old', title: 'old', cwd: '/work', updatedAt: 1000, origin: 'user' },
    { sessionId: 'other', title: 'other', cwd: '/elsewhere', updatedAt: 2000, origin: 'user' },
    { sessionId: 'child', title: 'child', cwd: '/work', updatedAt: 4000, origin: 'subagent' },
  ];
  const io = start({
    handlers: {
      'session.list': () => ({ items }),
    },
  });
  try {
    const filtered = await io.call('session/list', { cwd: '/work' }).result;
    assert.deepEqual(filtered.response.result.sessions, [
      { sessionId: 'new', cwd: '/work', title: 'new', updatedAt: new Date(3000).toISOString() },
      { sessionId: 'old', cwd: '/work', title: 'old', updatedAt: new Date(1000).toISOString() },
    ]);
    const all = await io.call('session/list', {}).result;
    assert.deepEqual(all.response.result.sessions.map((session) => session.sessionId), ['new', 'other', 'old']);
    assert.equal(io.created.filter((entry) => entry.kind === 'control').length, 1);
  } finally {
    await io.stop();
  }
});

test('session/set_mode applies the permission and emits current_mode_update', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { frames, response } = await io.call('session/set_mode', {
      sessionId: 's1',
      modeId: 'read-only',
    }).result;
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result, {});
    assert.deepEqual(frames.map((frame) => frame.params.update), [{
      sessionUpdate: 'current_mode_update',
      currentModeId: 'read-only',
    }]);
    const execute = io.sessions()[0].requests.find((entry) => entry.method === 'commands.execute');
    assert.deepEqual(execute.params, { line: '/permission read-only' });

    const invalid = await io.call('session/set_mode', { sessionId: 's1', modeId: 'root' }).result;
    assert.equal(invalid.response.error.code, -32602);
  } finally {
    await io.stop();
  }
});

test('session/set_model selects the provider/model selection', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { response } = await io.call('session/set_model', {
      sessionId: 's1',
      modelId: 'provider/model-with/slash',
    }).result;
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result, {});
    const select = io.sessions()[0].requests.find((entry) => entry.method === 'session.selectModelOnly');
    assert.deepEqual(select.params, { provider: 'provider', model: 'model-with/slash' });

    const invalid = await io.call('session/set_model', { sessionId: 's1', modelId: 'nope' }).result;
    assert.equal(invalid.response.error.code, -32602);
  } finally {
    await io.stop();
  }
});

test('session/prompt streams text, thought, tool calls, results, and images', async () => {
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        const sessionId = params.sessionId;
        client.emit('frame', frameEvent(sessionId, 'user/message', {
          message: { content: [{ type: 'text', text: 'hello' }] },
        }));
        client.emit('frame', frameEvent(sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', streamChunk(sessionId, { type: 'text-delta', text: 'hel' }));
        client.emit('frame', streamChunk(sessionId, { type: 'text-delta', text: 'lo' }));
        client.emit('frame', streamChunk(sessionId, { type: 'reasoning-delta', text: 'thinking' }));
        client.emit('frame', frameEvent(sessionId, 'tool/call', {
          callId: 'c1',
          name: 'read',
          arguments: '{"path":"src/a.js","line":7}',
        }));
        client.emit('frame', frameEvent(sessionId, 'tool/result', {
          message: {
            toolCallId: 'c1',
            content: [{ type: 'text', text: 'const x = 1;' }],
          },
        }));
        client.emit('frame', frameEvent(sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const prompt = [{
      type: 'text',
      text: 'look at the file',
    }, {
      type: 'image',
      mimeType: 'image/png',
      data: 'aGVsbG8=',
    }];
    const { frames, response } = await io.call('session/prompt', { sessionId: 's1', prompt }).result;
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result, { stopReason: 'end_turn' });

    const sent = io.sessions()[0].requests.find((entry) => entry.method === 'session.prompt');
    assert.deepEqual(sent.params, {
      text: 'look at the file',
      mode: 'queue',
      images: [{ mediaType: 'image/png', data: 'aGVsbG8=' }],
    });
    const updates = frames.map((frame) => frame.params.update);
    assert.deepEqual(updates.map((update) => update.sessionUpdate), [
      'agent_message_chunk',
      'agent_message_chunk',
      'agent_thought_chunk',
      'tool_call',
      'tool_call_update',
    ]);
    assert.equal(updates[0].content.text, 'hel');
    assert.equal(updates[2].content.text, 'thinking');
    assert.equal(updates[3].toolCallId, 'c1');
    assert.equal(updates[3].title, 'Read src/a.js');
    assert.deepEqual(updates[3].rawInput, { path: 'src/a.js', line: 7 });
    assert.deepEqual(updates[3].locations, [{ path: '/work/src/a.js', line: 7 }]);
    assert.equal(updates[4].status, 'completed');
    assert.equal(updates[4].rawOutput, 'const x = 1;');
    assert.deepEqual(updates[4].content, [{
      type: 'content',
      content: { type: 'text', text: 'const x = 1;' },
    }]);
  } finally {
    await io.stop();
  }
});

test('session/prompt completes on a bare turn/end', async () => {
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { response } = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'hello' }],
    }).result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('a session serves multiple turns over the same AttachClient', async () => {
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const first = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'one' }],
    }).result;
    const second = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'two' }],
    }).result;
    assert.deepEqual(first.response.result, { stopReason: 'end_turn' });
    assert.deepEqual(second.response.result, { stopReason: 'end_turn' });
    assert.equal(io.created.filter((entry) => entry.kind === 'session').length, 1);
    assert.equal(
      io.sessions()[0].requests.filter((entry) => entry.method === 'session.prompt').length,
      2,
    );
  } finally {
    await io.stop();
  }
});

test('session/prompt rejects a second prompt on the same session', async () => {
  let accepted = 0;
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        accepted += 1;
        if (accepted > 1) return { accepted: true };
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const promptSent = waitForRequest(client, 'session.prompt');
    const first = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'first' }],
    });
    await promptSent;
    const second = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'second' }],
    }).result;
    assert.equal(second.response.error.code, -32000);
    assert.match(second.response.error.message, /already running/u);
    io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } });
    const firstResponse = await first.result;
    assert.deepEqual(firstResponse.response.result, { stopReason: 'cancelled' });
  } finally {
    await io.stop();
  }
});

async function promptWithApproval(io, {
  toolName = 'bash',
  args = '{"command":"npm test"}',
  capabilities = ['approval.session-allow'],
  reason = 'needs permission',
  displayReason = undefined,
} = {}) {
  await io.call('session/new', { cwd: '/work' }).result;
  const client = io.sessions()[0];
  client.host = { capabilities };
  const promptSent = waitForRequest(client, 'session.prompt');
  const promptCall = io.call('session/prompt', {
    sessionId: 's1',
    prompt: [{ type: 'text', text: 'do the thing' }],
  });
  await promptSent;
  client.emit('frame', frameEvent('s1', 'turn/start', { turn: 1 }));
  client.emit('frame', frameEvent('s1', 'tool/call', {
    callId: 'c1',
    name: toolName,
    arguments: args,
  }));
  client.emit('interactive', {
    type: 'approval',
    sessionId: 's1',
    requestId: 'approval-1',
    toolName,
    callId: 'c1',
    reason,
    ...(displayReason === undefined ? {} : { displayReason }),
  });
  let permission;
  const frames = [];
  for (;;) {
    const frame = await io.reader.next();
    if (frame.method === 'session/request_permission') {
      permission = frame;
      break;
    }
    frames.push(frame);
  }
  return { client, promptCall, permission, frames };
}

test('session/request_permission maps allow_once to allowed-once', async () => {
  const io = start();
  try {
    const { client, promptCall, permission } = await promptWithApproval(io);
    assert.equal(permission.params.sessionId, 's1');
    assert.equal(permission.params.toolCall.toolCallId, 'c1');
    assert.equal(permission.params.toolCall.kind, 'execute');
    assert.equal(permission.params.toolCall.status, 'pending');
    assert.deepEqual(permission.params.toolCall.rawInput, { command: 'npm test' });
    assert.deepEqual(permission.params.options.map((option) => option.optionId), [
      'allow_once',
      'allow_always',
      'reject_once',
    ]);
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: permission.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });
    assert.deepEqual(await responded, { requestId: 'approval-1', outcome: 'allowed-once' });
    assert.equal(client.requests.some((entry) => entry.method === 'approval.allowSession'), false);
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('forwards interactive.ack before showing an approval dialog', async () => {
  const io = start();
  try {
    const { client, promptCall, permission } = await promptWithApproval(io);
    const ack = client.requests.find((entry) => entry.method === 'interactive.ack');
    assert.deepEqual(ack.params, { requestId: 'approval-1' });
    assert.equal(ack.options.timeoutMs, 2_000);
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: permission.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });
    await responded;
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    await promptCall.result;
  } finally {
    await io.stop();
  }
});

test('interactive-closed settles the dialog and keeps the approval chain alive', async () => {
  const io = start();
  try {
    const { client, promptCall, permission } = await promptWithApproval(io);
    client.emit('interactive-closed', {
      type: 'approval.closed',
      sessionId: 's1',
      requestId: 'approval-1',
      outcome: null,
      winner: 'web',
    });
    // A late answer for the already-closed dialog must not mirror a rule or
    // answer the Host again.
    io.send({
      jsonrpc: '2.0',
      id: permission.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_always' } },
    });
    // The chain is not deadlocked: a later approval still opens a dialog.
    client.emit('frame', frameEvent('s1', 'tool/call', {
      callId: 'c2',
      name: 'write',
      arguments: '{"path":"a.txt"}',
    }));
    client.emit('interactive', {
      type: 'approval',
      sessionId: 's1',
      requestId: 'approval-2',
      toolName: 'write',
      callId: 'c2',
      reason: 'second approval',
    });
    let second;
    for (;;) {
      const frame = await io.reader.next();
      if (frame.method === 'session/request_permission'
        && frame.params.toolCall.toolCallId === 'c2') {
        second = frame;
        break;
      }
    }
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: second.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });
    assert.deepEqual(await responded, { requestId: 'approval-2', outcome: 'allowed-once' });
    assert.equal(
      client.requests.some((entry) => entry.method === 'approval.respond'
        && entry.params.requestId === 'approval-1'),
      false,
    );
    assert.equal(client.requests.some((entry) => entry.method === 'approval.allowSession'), false);
    assert.equal(
      io.logs.some((entry) => entry.name === 'acp.permission-settled-externally'
        && entry.requestId === 'approval-1'),
      true,
    );
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('session/request_permission maps allow_always to a session rule plus allowed-once', async () => {
  const io = start();
  try {
    const { client, promptCall, permission } = await promptWithApproval(io);
    const allowSession = waitForRequest(client, 'approval.allowSession');
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: permission.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_always' } },
    });
    const rule = await allowSession;
    assert.equal(rule.rule.tool, 'bash');
    assert.deepEqual(rule.rule.commandPrefix.flat(), ['npm', 'test']);
    assert.deepEqual(await responded, { requestId: 'approval-1', outcome: 'allowed-once' });
    const methods = client.requests.map((entry) => entry.method);
    assert.equal(methods.indexOf('approval.allowSession') < methods.indexOf('approval.respond'), true);
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('session/request_permission maps reject_once and cancelled to rejected', async () => {
  for (const result of [
    { outcome: { outcome: 'selected', optionId: 'reject_once' } },
    { outcome: { outcome: 'cancelled' } },
  ]) {
    const io = start();
    try {
      const { client, promptCall, permission } = await promptWithApproval(io);
      const responded = waitForRequest(client, 'approval.respond');
      io.send({ jsonrpc: '2.0', id: permission.id, result });
      assert.deepEqual(await responded, { requestId: 'approval-1', outcome: 'rejected' });
      assert.equal(client.requests.some((entry) => entry.method === 'approval.allowSession'), false);
      client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
      const { response } = await promptCall.result;
      assert.deepEqual(response.result, { stopReason: 'end_turn' });
    } finally {
      await io.stop();
    }
  }
});

test('session/cancel releases an unanswered permission request', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const promptSent = waitForRequest(client, 'session.prompt');
    const promptCall = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'needs approval' }],
    });
    await promptSent;
    client.emit('frame', frameEvent('s1', 'turn/start', { turn: 1 }));
    client.emit('frame', frameEvent('s1', 'tool/call', {
      callId: 'c1',
      name: 'bash',
      arguments: '{"command":"npm test"}',
    }));
    client.emit('interactive', {
      type: 'approval',
      sessionId: 's1',
      requestId: 'approval-1',
      toolName: 'bash',
      callId: 'c1',
    });
    let permission;
    for (;;) {
      const frame = await io.reader.next();
      if (frame.method === 'session/request_permission') {
        permission = frame;
        break;
      }
    }
    assert.equal(permission.params.toolCall.toolCallId, 'c1');
    const responded = waitForRequest(client, 'approval.respond');
    io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } });
    assert.deepEqual(await responded, { requestId: 'approval-1', outcome: 'rejected' });
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'cancelled' });
  } finally {
    await io.stop();
  }
});

test('interactive-closed racing the approval queue is not reopened', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const promptSent = waitForRequest(client, 'session.prompt');
    const promptCall = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'race the close' }],
    });
    await promptSent;
    client.emit('frame', frameEvent('s1', 'turn/start', { turn: 1 }));
    // Both are emitted before the queued #answerInteractive starts.
    client.emit('interactive', {
      type: 'approval',
      sessionId: 's1',
      requestId: 'approval-race',
      toolName: 'bash',
      reason: 'already settled',
    });
    client.emit('interactive-closed', {
      type: 'approval.closed',
      sessionId: 's1',
      requestId: 'approval-race',
      outcome: null,
      winner: 'web',
    });
    client.emit('frame', frameEvent('s1', 'tool/call', {
      callId: 'c2',
      name: 'write',
      arguments: '{"path":"b.txt"}',
    }));
    client.emit('interactive', {
      type: 'approval',
      sessionId: 's1',
      requestId: 'approval-2',
      toolName: 'write',
      callId: 'c2',
      reason: 'still open',
    });
    let second;
    const seen = [];
    for (;;) {
      const frame = await io.reader.next();
      if (frame.method !== 'session/request_permission') continue;
      seen.push(frame.params.toolCall.toolCallId);
      if (frame.params.toolCall.toolCallId === 'c2') {
        second = frame;
        break;
      }
    }
    assert.equal(seen.includes('approval-race'), false);
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: second.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    });
    assert.deepEqual(await responded, { requestId: 'approval-2', outcome: 'allowed-once' });
    assert.equal(
      client.requests.some((entry) => entry.method === 'approval.respond'
        && entry.params.requestId === 'approval-race'),
      false,
    );
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    await promptCall.result;
  } finally {
    await io.stop();
  }
});

test('session/prompt cancels an unsupported question', async () => {
  const io = start();
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const promptSent = waitForRequest(client, 'session.prompt');
    const questionCancel = waitForRequest(client, 'question.cancel');
    const promptCall = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'ask me' }],
    });
    await promptSent;
    client.emit('frame', frameEvent('s1', 'turn/start', { turn: 1 }));
    client.emit('interactive', {
      type: 'question',
      sessionId: 's1',
      requestId: 'question-1',
      questions: [{ question: 'Which file?' }],
    });
    assert.deepEqual(await questionCancel, { requestId: 'question-1' });
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('session/cancel resolves the prompt as cancelled and cancels the Host turn', async () => {
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const promptSent = waitForRequest(client, 'session.prompt');
    const promptCall = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'long task' }],
    });
    await promptSent;
    const cancelled = waitForRequest(client, 'session.cancel');
    io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } });
    await cancelled;
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'cancelled' });
  } finally {
    await io.stop();
  }
});

test('a delayed cancelled turn/end does not complete the next prompt', async () => {
  let prompts = 0;
  const io = start({
    handlers: {
      'session.prompt': (params, client) => {
        prompts += 1;
        const sessionId = params.sessionId;
        if (prompts === 1) {
          client.emit('frame', frameEvent(sessionId, 'turn/start', { turn: 1 }));
          return { accepted: true };
        }
        // Trailing frames from the cancelled turn arrive after the new prompt.
        client.emit('frame', streamChunk(sessionId, { type: 'text-delta', text: 'stale' }));
        client.emit('frame', frameEvent(sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'cancelled' },
        }));
        // Only now does the new turn become visible.
        client.emit('frame', frameEvent(sessionId, 'user/message', {
          message: { content: [{ type: 'text', text: 'second' }] },
        }));
        client.emit('frame', frameEvent(sessionId, 'turn/start', { turn: 2 }));
        client.emit('frame', streamChunk(sessionId, { type: 'text-delta', text: 'fresh' }));
        client.emit('frame', frameEvent(sessionId, 'turn/end', {
          turn: 2,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const client = io.sessions()[0];
    const firstSent = waitForRequest(client, 'session.prompt');
    const first = io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'first' }],
    });
    await firstSent;
    io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } });
    const firstResponse = await first.result;
    assert.deepEqual(firstResponse.response.result, { stopReason: 'cancelled' });
    const second = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'second' }],
    }).result;
    assert.deepEqual(second.response.result, { stopReason: 'end_turn' });
    const texts = second.frames
      .filter((frame) => frame.method === 'session/update')
      .map((frame) => frame.params.update.content?.text)
      .filter((text) => typeof text === 'string');
    assert.deepEqual(texts, ['fresh']);
    assert.equal(io.logs.some((entry) => entry.name === 'acp.ignored-stale-turn-end'), true);
  } finally {
    await io.stop();
  }
});

test('session/prompt waits for running subagents by default', async () => {
  let summaries = 0;
  const io = start({
    capabilities: ['subagent.summary'],
    handlers: {
      'subagent.summary': () => {
        summaries += 1;
        return { running: summaries < 3 ? 2 : 0 };
      },
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { response } = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'spawn work' }],
    }).result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
    assert.equal(summaries >= 3, true);
    assert.match(io.stderrText(), /waiting for 2 running subagents/u);
    assert.equal(io.logs.some((entry) => entry.name === 'acp.waiting-for-subagents'), true);
  } finally {
    await io.stop();
  }
});

test('a parent follow-up turn supersedes the subagent wait and is streamed', async () => {
  let summaries = 0;
  const io = start({
    capabilities: ['subagent.summary'],
    handlers: {
      'subagent.summary': (params, client) => {
        summaries += 1;
        if (summaries === 1) return { running: 1 };
        if (summaries === 2) {
          client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 2 }));
          client.emit('frame', streamChunk(params.sessionId, { type: 'text-delta', text: 'follow-up' }));
          client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
            turn: 2,
            reason: { kind: 'complete' },
          }));
          return { running: 0 };
        }
        return { running: 0 };
      },
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { frames, response } = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'spawn work' }],
    }).result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
    assert.equal(summaries >= 3, true);
    const texts = frames
      .filter((frame) => frame.method === 'session/update')
      .map((frame) => frame.params.update.content?.text)
      .filter((text) => typeof text === 'string');
    assert.deepEqual(texts, ['follow-up']);
  } finally {
    await io.stop();
  }
});

test('waitSubagents false finishes on turn/end without consulting subagent.summary', async () => {
  let summaries = 0;
  const io = start({
    options: { waitSubagents: false },
    capabilities: ['subagent.summary'],
    handlers: {
      'subagent.summary': () => {
        summaries += 1;
        return { running: 5 };
      },
      'session.prompt': (params, client) => {
        client.emit('frame', frameEvent(params.sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', frameEvent(params.sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
        return { accepted: true };
      },
    },
  });
  try {
    await io.call('session/new', { cwd: '/work' }).result;
    const { response } = await io.call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'spawn work' }],
    }).result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
    assert.equal(summaries, 0);
  } finally {
    await io.stop();
  }
});

test('concurrent sessions use separate AttachClients and stay isolated', async () => {
  let sessionIndex = 0;
  const createClient = async ({ kind }) => {
    if (kind === 'control') return makeClient();
    sessionIndex += 1;
    const label = sessionIndex;
    const client = makeClient({ defaultSessionId: `session-${label}` });
    const base = client.request;
    client.request = async (method, params = {}, options = {}) => {
      if (method === 'session.prompt') {
        const sessionId = params.sessionId;
        client.emit('frame', frameEvent(sessionId, 'turn/start', { turn: 1 }));
        client.emit('frame', streamChunk(sessionId, { type: 'text-delta', text: `client-${label}` }));
        client.emit('frame', frameEvent(sessionId, 'turn/end', {
          turn: 1,
          reason: { kind: 'complete' },
        }));
      }
      return base(method, params, options);
    };
    return client;
  };
  const io = start({ createClient });
  try {
    const one = await io.call('session/new', { cwd: '/one' }).result;
    const two = await io.call('session/new', { cwd: '/two' }).result;
    assert.notEqual(one.response.result.sessionId, two.response.result.sessionId);
    assert.equal(io.created.filter((entry) => entry.kind === 'session').length, 2);
    assert.equal(io.created.filter((entry) => entry.kind === 'control').length, 1);

    const firstCall = io.call('session/prompt', {
      sessionId: one.response.result.sessionId,
      prompt: [{ type: 'text', text: 'one' }],
    });
    const secondCall = io.call('session/prompt', {
      sessionId: two.response.result.sessionId,
      prompt: [{ type: 'text', text: 'two' }],
    });
    const notifications = await Promise.all([io.reader.next(), io.reader.next()]);
    await Promise.all([firstCall.result, secondCall.result]);
    const updates = notifications
      .filter((frame) => frame.method === 'session/update')
      .map((frame) => ({ sessionId: frame.params.sessionId, text: frame.params.update.content.text }));
    assert.deepEqual(updates.map((update) => update.text).sort(), ['client-1', 'client-2']);
    const expected = new Map([
      [one.response.result.sessionId, 'client-1'],
      [two.response.result.sessionId, 'client-2'],
    ]);
    for (const update of updates) {
      assert.equal(expected.get(update.sessionId), update.text);
    }
  } finally {
    await io.stop();
  }
});

test('concurrent loads for one session dispose the replaced connection', async () => {
  const io = start();
  try {
    const first = io.call('session/load', { sessionId: 'shared' });
    const second = io.call('session/load', { sessionId: 'shared' });
    const [one, two] = await Promise.all([first.result, second.result]);
    assert.equal(one.response.error, undefined);
    assert.equal(two.response.error, undefined);
    const clients = io.sessions();
    assert.equal(clients.length, 2);
    assert.equal(clients.filter((client) => client.closed === true).length, 1);
  } finally {
    await io.stop();
  }
});

test('the adapter rewrites the default session id from each mock client', async () => {
  let index = 0;
  const io = start({
    createClient: async ({ kind }) => {
      if (kind === 'control') return makeClient();
      index += 1;
      return makeClient({ defaultSessionId: `session-${index}` });
    },
  });
  try {
    const first = await io.call('session/new', {}).result;
    const second = await io.call('session/new', {}).result;
    assert.equal(first.response.result.sessionId, 'session-1');
    assert.equal(second.response.result.sessionId, 'session-2');
  } finally {
    await io.stop();
  }
});

test('non-empty mcpServers is ignored on every session entry point', async () => {
  const io = start();
  try {
    await io.call('session/new', { mcpServers: [{ name: 'a' }] }).result;
    await io.call('session/load', { sessionId: 's1', mcpServers: [{ name: 'b' }] }).result;
    await io.call('session/resume', { sessionId: 's1', mcpServers: [{ name: 'c' }] }).result;
    const ignored = io.logs.filter((entry) => entry.name === 'acp.mcp-servers-ignored');
    assert.equal(ignored.length, 3);
    assert.deepEqual(ignored.map((entry) => entry.count), [1, 1, 1]);
  } finally {
    await io.stop();
  }
});

test('the control client reconnects after its connection closes', async () => {
  let controlIndex = 0;
  const io = start({
    createClient: async ({ kind }) => {
      if (kind === 'control') {
        controlIndex += 1;
        const label = controlIndex;
        return makeClient({
          handlers: {
            'session.list': () => ({
              items: [{
                sessionId: `session-${label}`,
                cwd: '/work',
                title: 'control',
                updatedAt: 1,
                origin: 'user',
              }],
            }),
          },
        });
      }
      return makeClient();
    },
  });
  try {
    const first = await io.call('session/list', {}).result;
    assert.equal(first.response.result.sessions[0].sessionId, 'session-1');
    const firstControl = io.control();
    assert.notEqual(firstControl, null);
    firstControl.emit('close', new Error('ssh drop'));
    const second = await io.call('session/list', {}).result;
    assert.equal(second.response.result.sessions[0].sessionId, 'session-2');
    assert.equal(io.created.filter((entry) => entry.kind === 'control').length, 2);
    assert.notEqual(io.control(), firstControl);
  } finally {
    await io.stop();
  }
});

test('a session close fails a pending snapshot wait immediately', async () => {
  let opened;
  const openSeen = new Promise((resolve) => {
    opened = resolve;
  });
  const io = start({
    snapshotTimeoutMs: 60_000,
    createClient: async ({ kind }) => {
      if (kind === 'control') return makeClient();
      return makeClient({
        handlers: {
          'session.open': (params, client) => {
            opened(client);
            // Never resolves: only the close can fail the load.
            return new Promise(() => {});
          },
        },
      });
    },
  });
  try {
    const loadCall = io.call('session/load', { sessionId: 'old-1' });
    const client = await openSeen;
    const started = Date.now();
    client.emit('close', new Error('gone'));
    const { response } = await loadCall.result;
    assert.equal(response.error.code, -32000);
    assert.match(response.error.message, /closed|snapshot/iu);
    assert.equal(Date.now() - started < 1_000, true);
  } finally {
    await io.stop();
  }
});

test('a request buffered before stdin EOF still receives its response', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const io = start({
    handlers: {
      'session.list': async () => {
        await gate;
        return { items: [] };
      },
    },
  });
  try {
    const pending = io.call('session/list', {});
    io.stdin.end();
    release();
    const { response } = await pending.result;
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result, { sessions: [] });
    assert.equal(await io.run, 0);
  } finally {
    if (!io.stdin.writableEnded) io.stdin.end();
    await io.run;
  }
});

test('danger-full-access omits allow_always and never mirrors a session rule', async () => {
  const io = start();
  try {
    const { client, promptCall, permission } = await promptWithApproval(io, {
      args: JSON.stringify({
        command: 'rm -rf /tmp/x',
        sandbox_permissions: 'danger-full-access',
      }),
      displayReason: 'This disables the sandbox',
    });
    assert.deepEqual(permission.params.options.map((option) => option.optionId), [
      'allow_once',
      'reject_once',
    ]);
    assert.match(permission.params.toolCall.title, /This disables the sandbox/u);
    const content = permission.params.toolCall.content
      .map((block) => block.content?.text ?? '')
      .join('\n');
    assert.match(content, /danger-full-access/u);
    const responded = waitForRequest(client, 'approval.respond');
    io.send({
      jsonrpc: '2.0',
      id: permission.id,
      result: { outcome: { outcome: 'selected', optionId: 'allow_always' } },
    });
    assert.deepEqual(await responded, { requestId: 'approval-1', outcome: 'allowed-once' });
    assert.equal(client.requests.some((entry) => entry.method === 'approval.allowSession'), false);
    assert.equal(
      io.logs.some((entry) => entry.name === 'acp.danger-allow-always-ignored'),
      true,
    );
    client.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    const { response } = await promptCall.result;
    assert.deepEqual(response.result, { stopReason: 'end_turn' });
  } finally {
    await io.stop();
  }
});

test('an oversized complete line is reported once and the next frame parses', async () => {
  const io = start({ maxLineBytes: 128 });
  try {
    const initialize = io.reader.untilResponse(1);
    io.stdin.write(`${'x'.repeat(300)}\n${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    })}\n`);
    const error = await io.reader.next();
    assert.equal(error.id, null);
    assert.equal(error.error.code, -32700);
    const { response } = await initialize;
    assert.equal(response.result.protocolVersion, 1);
  } finally {
    await io.stop();
  }
});

test('an oversized partial line is discarded until its newline', async () => {
  const io = start({ maxLineBytes: 128 });
  try {
    io.stdin.write('x'.repeat(300));
    const error = await io.reader.next();
    assert.equal(error.error.code, -32700);
    io.stdin.write('y'.repeat(20));
    io.stdin.write('\n');
    const { frames, response } = await io.call('initialize', {}).result;
    assert.equal(response.error, undefined);
    assert.equal(response.result.protocolVersion, 1);
    assert.deepEqual(frames, []);
  } finally {
    await io.stop();
  }
});

test('runAcp serves until stdin ends and returns a clean exit code', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const reader = new FrameReader(stdout);
  const run = runAcp({}, {
    stdin,
    stdout,
    stderr,
    env: {},
    log: null,
    createClient: async () => makeClient(),
    installSignals: false,
    snapshotTimeoutMs: 500,
  });
  const response = reader.untilResponse(1);
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  const { response: initialized } = await response;
  assert.equal(initialized.result.protocolVersion, 1);
  stdin.end();
  assert.equal(await run, 0);
});

test('standalone env defaults fill only unset options', () => {
  const env = {
    DSH_HOME: '/nonexistent-dsh-home',
    DSH_ATTACH_SSH: 'env-host',
    DSH_ATTACH_PERMISSION: 'auto',
    DSH_ATTACH_MODEL: 'p/m',
    DSH_ATTACH_WAIT_SUBAGENTS: '0',
  };
  const options = applyAcpEnvDefaults({ }, env);
  assert.equal(options.ssh, 'env-host');
  assert.equal(options.permission, 'auto');
  assert.equal(options.model, 'p/m');
  assert.equal(options.waitSubagents, false);
  const explicit = applyAcpEnvDefaults({ ssh: 'cli-host', waitSubagents: true }, env);
  assert.equal(explicit.ssh, 'cli-host');
  assert.equal(explicit.waitSubagents, true);
});

test('runAcpCli handles -v and -h without starting a server', async () => {
  const capture = () => {
    const chunks = [];
    return { stream: { write: (text) => chunks.push(String(text)) }, text: () => chunks.join('') };
  };
  const stdout = capture();
  const stderr = capture();
  const version = await runAcpCli(['-v'], { stdout: stdout.stream, stderr: stderr.stream });
  assert.equal(version, 0);
  assert.match(stdout.text(), new RegExp(`dsh-attach-acp ${VERSION}`, 'u'));
  assert.equal(stderr.text(), '');

  const helpStdout = capture();
  const help = await runAcpCli(['-h'], { stdout: helpStdout.stream, stderr: capture().stream });
  assert.equal(help, 0);
  assert.match(helpStdout.text(), /Agent Client Protocol/u);

  const bad = await runAcpCli(['--nope'], { stdout: capture().stream, stderr: capture().stream });
  assert.equal(bad, 2);

  const exec = await runAcpCli(['--exec'], { stdout: capture().stream, stderr: capture().stream, env: {} });
  assert.equal(exec, 2, '--acp is implied, so --exec is a conflict');
});

test('runAcpCli parses standalone arguments and applies env defaults', async () => {
  const env = {
    DSH_HOME: '/nonexistent-dsh-home',
    DSH_ATTACH_SSH: 'env-host',
    DSH_ATTACH_PERMISSION: 'auto',
    DSH_ATTACH_MODEL: 'p/m',
    DSH_ATTACH_WAIT_SUBAGENTS: '0',
  };
  const events = [];
  const stdin = new PassThrough();
  const run = runAcpCli(['--ssh', 'cli-host'], {
    stdin,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    env,
    log: { event: (name, data) => events.push([name, data]) },
    createClient: async () => {
      throw new Error('no Host should be contacted');
    },
  });
  stdin.end();
  assert.equal(await run, 0);
  const start = events.find(([name]) => name === 'acp.start')?.[1];
  assert.equal(start.remote, true);
  assert.equal(start.permission, 'auto');
  assert.equal(start.model, 'p/m');
  assert.equal(start.waitSubagents, false);
});

test('protocol helpers project tools, content, modes, and models', () => {
  assert.equal(toolKindOf('read'), 'read');
  assert.equal(toolKindOf('write'), 'edit');
  assert.equal(toolKindOf('apply_patch'), 'edit');
  assert.equal(toolKindOf('bash'), 'execute');
  assert.equal(toolKindOf('web_search'), 'search');
  assert.equal(toolKindOf('web_fetch'), 'fetch');
  assert.equal(toolKindOf('mystery'), 'other');

  const prompt = promptFromContent([
    { type: 'text', text: 'hello' },
    { type: 'resource', resource: { uri: 'file:///a.txt', text: 'resource body' } },
    { type: 'resource_link', uri: 'https://example.com', name: 'Example' },
    { type: 'image', mimeType: 'image/png', data: 'abc' },
  ]);
  assert.match(prompt.text, /hello/u);
  assert.match(prompt.text, /resource body/u);
  assert.match(prompt.text, /\[Example\]\(https:\/\/example.com\)/u);
  assert.deepEqual(prompt.images, [{ mediaType: 'image/png', data: 'abc' }]);
  assert.throws(() => promptFromContent([]), (error) => error.code === -32602);
  assert.throws(
    () => promptFromContent([{ type: 'image', mimeType: 'image/svg+xml', data: 'x' }]),
    (error) => error.code === -32602,
  );

  assert.equal(permissionOutcomeOf({ outcome: { outcome: 'selected', optionId: 'allow_once' } }), 'allow_once');
  assert.equal(permissionOutcomeOf({ outcome: 'selected', optionId: 'allow_always' }), 'allow_always');
  assert.equal(permissionOutcomeOf({ outcome: { outcome: 'cancelled' } }), 'cancelled');
  assert.equal(permissionOutcomeOf({ outcome: { outcome: 'selected', optionId: 'other' } }), 'reject_once');
  assert.equal(negotiateProtocolVersion(3), 1);
  assert.equal(negotiateProtocolVersion(1), 1);
  assert.deepEqual(permissionOptionsFor('danger-full-access').map((option) => option.optionId), [
    'allow_once',
    'reject_once',
  ]);
  assert.deepEqual(permissionOptionsFor('workspace-write').map((option) => option.optionId), [
    'allow_once',
    'allow_always',
    'reject_once',
  ]);

  const boundedCalls = new Map();
  for (let index = 0; index < 5; index += 1) {
    rememberToolCall(boundedCalls, `c${index}`, { name: 'read' }, 3);
  }
  assert.deepEqual([...boundedCalls.keys()], ['c2', 'c3', 'c4']);

  const finishedCall = new Map([['c1', { name: 'bash', arguments: '{"command":"ls"}' }]]);
  const finished = toolResultUpdateOf({
    message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] },
  }, finishedCall);
  assert.equal(finished.status, 'completed');
  assert.equal(finishedCall.get('c1').arguments, undefined);

  assert.equal(modelStateFromCatalog({ groups: [] }, undefined), undefined);
  assert.deepEqual(modelStateFromCatalog({
    default: { provider: 'p', model: 'm1' },
    groups: [{ id: 'p', models: [{ id: 'm1', name: 'One' }] }],
  }), {
    currentModelId: 'p/m1',
    availableModels: [{ modelId: 'p/m1', name: 'One' }],
  });

  const updates = sessionUpdatesFromSnapshot([{
    type: 'event',
    event: {
      type: 'tool/call',
      data: { callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' },
    },
  }, {
    type: 'event',
    event: {
      type: 'tool/result',
      data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] } },
    },
  }]);
  assert.deepEqual(updates.map((update) => update.sessionUpdate), ['tool_call', 'tool_call_update']);
  assert.equal(updates[0].kind, 'execute');
  assert.equal(updates[1].status, 'completed');

  assert.equal(new AcpError('x').code, -32603);
});

test('ACP refreshes permission catalog on permission-catalog-changed and retries transient failures', async () => {
  let attempt = 0;
  const io = start({
    handlers: {
      'permission.catalog': () => {
        attempt += 1;
        if (attempt === 1) throw new Error('temporary failure');
        if (attempt === 2) {
          return {
            supported: true,
            catalog: {
              options: [{ value: 'workspace-write', name: 'Workspace' }],
              defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
              defaultPreset: 'workspace-write',
            },
          };
        }
        return {
          supported: true,
          catalog: {
            options: [
              { value: 'workspace-write', name: 'Workspace' },
              { value: 'auto', name: 'Auto' },
            ],
            defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
            defaultPreset: 'workspace-write',
          },
        };
      },
    },
  });
  try {
    // First call hits a transient error and yields empty modes without caching the error.
    const first = await io.call('session/new', { cwd: '/work' }).result;
    assert.deepEqual(first.response.result.modes.availableModes, []);
    // Next call retries and succeeds.
    const rejected = await io.call('session/set_mode', { sessionId: 's1', modeId: 'auto' }).result;
    assert.equal(rejected.response.error.code, -32602);
    // Live catalog change invalidates the cache so newly registered `auto` is accepted.
    const control = io.created.find((entry) => entry.kind === 'control').client;
    control.emit('permission-catalog-changed', { type: 'permission.catalog-changed' });
    const accepted = await io.call('session/set_mode', { sessionId: 's1', modeId: 'auto' }).result;
    assert.deepEqual(accepted.response.result, {});
    assert.equal(attempt, 3);
  } finally {
    await io.stop();
  }
});

test('ACP respects stdout backpressure and coalesces queued text chunks until drain', async () => {
  const { PassThrough } = await import('node:stream');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const written = [];
  let hold = false;
  const origWrite = stdout.write.bind(stdout);
  stdout.write = (chunk, ...rest) => {
    written.push(JSON.parse(String(chunk)));
    origWrite(chunk, ...rest);
    if (hold) return false;
    return true;
  };

  const sessionClient = makeClient({ defaultSessionId: 's1' });
  const controlClient = makeClient({ defaultSessionId: 's1' });
  const server = new AcpServer({
    stdin,
    stdout,
    stderr: new PassThrough(),
    installSignals: false,
    createClient: async (kind) => (kind === 'control' ? controlClient : sessionClient),
  });
  const run = server.run();
  try {
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: '/work' } })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 15));
    const promptSent = waitForRequest(sessionClient, 'session.prompt');
    stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'session/prompt',
      params: { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] },
    })}\n`);
    await promptSent;
    sessionClient.emit('frame', frameEvent('s1', 'turn/start', { turn: 1 }));

    // Trigger backpressure on the first chunk; subsequent chunks should queue and coalesce.
    hold = true;
    written.length = 0;
    sessionClient.emit('frame', {
      sessionId: 's1',
      frame: { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'A' } } },
    });
    sessionClient.emit('frame', {
      sessionId: 's1',
      frame: { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'B' } } },
    });
    sessionClient.emit('frame', {
      sessionId: 's1',
      frame: { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'C' } } },
    });
    assert.equal(written.length, 1);
    assert.equal(written[0].params.update.content.text, 'A');

    hold = false;
    stdout.emit('drain');
    assert.equal(written.length, 2);
    assert.equal(written[1].params.update.content.text, 'BC');

    sessionClient.emit('frame', frameEvent('s1', 'turn/end', { turn: 1, reason: { kind: 'complete' } }));
    await new Promise((resolve) => setTimeout(resolve, 15));
  } finally {
    stdin.end();
    await run;
  }
});
