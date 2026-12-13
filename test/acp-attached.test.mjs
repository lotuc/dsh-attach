/**
 * End-to-end regression tests for `dsh-attach --acp` in *attached* mode.
 *
 * Unlike `test/acp.test.mjs`, which covers the ACP protocol against fake
 * AttachClients, these tests wire the ACP server to **real** AttachClients
 * connected to a real AttachServer (the `withAttachHost` fixture). They pin the
 * property that makes attached mode distinct: an ACP editor joins a Session
 * that an already-running DSH Host is serving, so the editor and another
 * AttachClient can follow the same live Session at the same time.
 *
 * The fixture's `state.followFrames` is only drained when `session.open`
 * starts, so a frame pushed after a follower has attached is never delivered.
 * `createLiveSessionFixture` replaces the fixture's `sessionController.follow`
 * with a per-follower queue so the tests can push frames the way a live Host
 * would. The Host, socket, and both clients stay real; only the fake
 * controller's stream is made live.
 */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { AcpServer } from '../lib/client/acp.js';
import { AttachClient } from '../lib/client/connection.js';
import { createHostFixture, withAttachHost } from './helpers/attach-host.mjs';

/** Minimal NDJSON reader for the ACP server's stdout. */
class FrameReader {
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
    // A response's notification burst (for example session/load replay) is
    // written before the response itself, so capture it per pending waiter.
    for (const waiter of this.#responseWaiters.values()) waiter.frames.push(frame);
  }

  untilResponse(id, timeoutMs = 2_000) {
    const key = String(id);
    const known = this.#responses.get(key);
    if (known !== undefined) {
      this.#responses.delete(key);
      return Promise.resolve({ frames: [], response: known });
    }
    return new Promise((resolve, reject) => {
      const entry = {
        frames: [],
        timer: null,
        resolve: (value) => {
          clearTimeout(entry.timer);
          resolve(value);
        },
      };
      entry.timer = setTimeout(() => {
        this.#responseWaiters.delete(key);
        reject(new Error(`timed out waiting for ACP response ${key}`));
      }, timeoutMs);
      entry.timer.unref?.();
      this.#responseWaiters.set(key, entry);
    });
  }
}

// The Host wraps a controller frame as `{type: 'frame', sessionId, frame}`;
// the controller itself yields the bare frame.
function frameEvent(type, data, extra = {}) {
  return { type: 'event', event: { type, ...extra, data } };
}

function assistantStreamChunk(text) {
  return {
    type: 'assistant-stream',
    frame: { type: 'chunk', turn: 1, step: 0, attemptId: 'a1', chunk: { type: 'text-delta', text } },
  };
}

function turnEnd(turn = 1) {
  return frameEvent('turn/end', { turn, reason: { kind: 'end_turn' } });
}

/**
 * A Host fixture that streams pushed frames to every follower attached at
 * push time, mirroring a live Host rather than the open-time-only
 * `state.followFrames` array.
 */
function createLiveSessionFixture() {
  const fixture = createHostFixture();
  const followers = new Set();

  fixture.ctx.sessionController.follow = (request, signal) => {
    fixture.calls.push(['session.follow', request]);
    const follower = { queue: [], wake: null };
    followers.add(follower);
    const onAbort = () => {
      const wake = follower.wake;
      follower.wake = null;
      wake?.();
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    return (async function* follow() {
      try {
        if (fixture.state.followError !== null) throw fixture.state.followError;
        yield fixture.state.snapshot;
        while (!signal?.aborted) {
          if (follower.queue.length === 0) {
            await new Promise((resolve) => { follower.wake = resolve; });
          }
          while (follower.queue.length > 0) yield follower.queue.shift();
        }
      } finally {
        followers.delete(follower);
        signal?.removeEventListener?.('abort', onAbort);
      }
    })();
  };

  const push = (message) => {
    for (const follower of followers) {
      follower.queue.push(message);
      const wake = follower.wake;
      follower.wake = null;
      wake?.();
    }
  };

  return { fixture, push, followers };
}

/**
 * Run an ACP server whose every client is a real AttachClient connected to the
 * fixture Host. The descriptor from `withAttachHost` is passed explicitly so
 * the adapter does not have to rediscover it through DSH_HOME.
 */
function startAcp({ descriptor, home = '' }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const logs = [];
  const created = [];
  const createClient = async ({ kind }) => {
    const client = new AttachClient();
    try {
      await client.connect({
        socketPath: descriptor.socketPath,
        token: descriptor.token,
        timeoutMs: 2_000,
      });
    } catch (error) {
      client.close();
      throw error;
    }
    created.push({ kind, client });
    return client;
  };
  const server = new AcpServer({
    options: { waitSubagents: false },
    env: { DSH_HOME: home },
    stdin,
    stdout,
    stderr,
    log: { path: null, event: (name, data = {}) => logs.push({ name, ...data }) },
    createClient,
    snapshotTimeoutMs: 2_000,
    subagentPollMs: 5,
    subagentGraceMs: 0,
    installSignals: false,
  });
  const run = server.run();
  const reader = new FrameReader(stdout);
  let stderrText = '';
  stderr.setEncoding('utf8');
  stderr.on('data', (chunk) => {
    stderrText += chunk;
  });
  let nextId = 1;
  const send = (value) => stdin.write(`${JSON.stringify(value)}\n`);
  const call = (method, params = {}) => {
    const id = nextId++;
    // Arm the response reader before writing so synchronous notification
    // bursts are captured together with the response.
    const result = reader.untilResponse(id);
    send({ jsonrpc: '2.0', id, method, params });
    return { id, result };
  };
  return {
    created,
    logs,
    reader,
    run,
    call,
    send,
    stderrText: () => stderrText,
    async stop() {
      if (!stdin.writableEnded) stdin.end();
      return run;
    },
  };
}

function nextFrame(client, predicate, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const finish = (error, message) => {
      clearTimeout(timer);
      client.off('frame', listener);
      if (error !== null) reject(error);
      else resolve(message);
    };
    const listener = (message) => {
      if (predicate(message)) finish(null, message);
    };
    const timer = setTimeout(() => finish(new Error('timed out waiting for a Host frame')), timeoutMs);
    timer.unref?.();
    client.on('frame', listener);
  });
}

async function waitFor(predicate, description, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${description}`);
}

test('ACP session/load follows the same live Session as another AttachClient', async () => {
  const live = createLiveSessionFixture();
  await withAttachHost(async ({ client, descriptor, calls, home }) => {
    const io = startAcp({ descriptor, home });
    try {
      const initialized = await io.call('initialize', { protocolVersion: 1 }).result;
      assert.equal(initialized.response.error, undefined);

      // The helper's own AttachClient joins the live Session first.
      const helperSnapshot = nextFrame(client, (message) => message.frame?.type === 'snapshot');
      assert.deepEqual(
        await client.request('session.open', { sessionId: 's1' }),
        { sessionId: 's1', applied: true },
      );
      await helperSnapshot;

      // Then the ACP editor loads the same Session over its own connection.
      const loaded = await io.call('session/load', { sessionId: 's1' }).result;
      assert.equal(loaded.response.error, undefined);
      assert.equal(loaded.response.result.modes.currentModeId, 'workspace-write');

      // Two real socket connections now follow one live Session.
      const follows = calls.filter((call) => call[0] === 'session.follow');
      assert.equal(follows.length, 2);
      assert.deepEqual(follows.map((call) => call[1].address), [
        { kind: 'session', sessionId: 's1' },
        { kind: 'session', sessionId: 's1' },
      ]);

      // Both client kinds are real AttachClients bound to the fixture socket.
      assert.deepEqual(io.created.map((entry) => entry.kind), ['session', 'control']);
      for (const entry of io.created) {
        assert.equal(entry.client instanceof AttachClient, true);
        assert.equal(entry.client.descriptor.socketPath, descriptor.socketPath);
        assert.equal(entry.client.host.protocol, descriptor.protocol);
      }

      const prompted = io.call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hello from ACP' }],
      });
      await waitFor(
        () => calls.some((call) => call[0] === 'session.prompt'),
        'the Host to receive the ACP prompt',
      );

      const helperChunk = nextFrame(client, (message) => message.frame?.type === 'assistant-stream');
      const helperTurnEnd = nextFrame(
        client,
        (message) => message.frame?.type === 'event' && message.frame.event?.type === 'turn/end',
      );
      live.push(frameEvent('turn/start', { turn: 1 }));
      live.push(assistantStreamChunk('one live turn'));
      live.push(turnEnd());

      const chunk = await helperChunk;
      assert.equal(chunk.sessionId, 's1');
      assert.equal(chunk.frame.frame.chunk.text, 'one live turn');
      const ended = await helperTurnEnd;
      assert.equal(ended.frame.event.data.turn, 1);

      const { frames, response } = await prompted.result;
      assert.equal(response.error, undefined);
      assert.equal(response.result.stopReason, 'end_turn');
      const updates = frames
        .filter((frame) => frame.method === 'session/update')
        .map((frame) => frame.params.update);
      const streamed = updates.find((update) => update.sessionUpdate === 'agent_message_chunk');
      assert.ok(streamed, `no agent_message_chunk in ${JSON.stringify(updates)}`);
      assert.deepEqual(streamed.content, { type: 'text', text: 'one live turn' });
    } finally {
      await io.stop();
    }
  }, { fixture: live.fixture });
});

test('an ACP prompt on an attached Session reaches the Host controller', async () => {
  const live = createLiveSessionFixture();
  await withAttachHost(async ({ descriptor, calls, home }) => {
    const io = startAcp({ descriptor, home });
    try {
      await io.call('initialize', { protocolVersion: 1 }).result;
      const loaded = await io.call('session/load', { sessionId: 's1' }).result;
      assert.equal(loaded.response.error, undefined);

      const prompted = io.call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'summarize the change' }],
      });
      await waitFor(
        () => calls.some((call) => call[0] === 'session.prompt'),
        'the Host to record session.prompt',
      );
      const prompt = calls.find((call) => call[0] === 'session.prompt')[1];
      assert.equal(prompt.sessionId, 's1');
      assert.equal(prompt.mode, 'queue');
      assert.deepEqual(prompt.content, [{ type: 'text', text: 'summarize the change' }]);
      assert.equal(typeof prompt.requestId, 'string');
      assert.equal(prompt.requestId.length > 0, true);

      // The prompt response settles only when the Host ends the turn.
      live.push(frameEvent('turn/start', { turn: 1 }));
      live.push(turnEnd());
      const { response } = await prompted.result;
      assert.equal(response.error, undefined);
      assert.equal(response.result.stopReason, 'end_turn');
    } finally {
      await io.stop();
    }
  }, { fixture: live.fixture });
});

test('session/load replays durable history through a real AttachClient', async () => {
  const live = createLiveSessionFixture();
  live.fixture.state.snapshot = {
    ...live.fixture.state.snapshot,
    records: [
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
    ],
    projections: {
      asOfSeq: 1,
      values: { permissions: { currentValue: 'read-only' } },
    },
  };
  await withAttachHost(async ({ descriptor, calls, home }) => {
    const io = startAcp({ descriptor, home });
    try {
      const loaded = await io.call('session/load', { sessionId: 's1' }).result;
      assert.equal(loaded.response.error, undefined);
      assert.equal(loaded.response.result.modes.currentModeId, 'read-only');
      const updates = loaded.frames
        .filter((frame) => frame.method === 'session/update')
        .map((frame) => frame.params.update);
      assert.deepEqual(updates.map((update) => update.sessionUpdate), [
        'user_message_chunk',
        'agent_message_chunk',
      ]);
      assert.equal(updates[0].content.text, 'please fix it');
      assert.equal(updates[1].content.text, 'on it');
      assert.equal(calls.filter((call) => call[0] === 'session.follow').length, 1);
    } finally {
      await io.stop();
    }
  }, { fixture: live.fixture });
});
