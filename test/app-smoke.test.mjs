import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { stripTerminalSequences } from '@earendil-works/pi-tui';

import { AssistantRow, NoteRow, ReasoningRow } from '../lib/client/transcript.js';
import { AttachApp } from '../lib/client/app.js';
import { normalizeInbox } from '../lib/client/inbox.js';

class FakeTui {
  constructor(terminal) {
    this.terminal = terminal;
    this.overlays = [];
    this.layout = null;
    this.focus = null;
    this.stopped = false;
    this.inputListeners = [];
  }
  start() {}
  stop() { this.stopped = true; }
  requestRender() {}
  setLayoutRoot(layout) { this.layout = layout; }
  setFocus(component) { this.focus = component; }
  addInputListener(listener) { this.inputListeners.push(listener); }
  showOverlay(component, options) {
    const handle = { component, options, hidden: false, hide() { this.hidden = true; } };
    this.overlays.push(handle);
    return handle;
  }
}

class FakeClient extends EventEmitter {
  constructor() {
    super();
    this.host = {
      capabilities: [
        'session.fork',
        'session.archive',
        'session.pin',
        'session.presets',
        'sandbox.roots',
        'approval.session-allow',
      ],
      pluginVersion: '2026.1112.0920',
    };
    this.closed = false;
    this.requests = [];
    this.requestCalls = [];
    this.approvalOutcomes = [];
    this.sessionAllowRequests = [];
    this.modelSelection = null;
    this.defaultModel = null;
  }
  async request(method, params) {
    this.requests.push(method);
    this.requestCalls.push({ method, params });
    switch (method) {
      case 'approval.allowSession':
        this.sessionAllowRequests.push(params?.rule);
        return { accepted: true, rules: this.sessionAllowRequests.length };
      case 'sandbox.dirs':
        return { supported: true, directories: ['/work/.cache'] };
      case 'sandbox.allowDir':
        return { supported: true, directory: params?.directory, registered: true, directories: [params?.directory] };
      case 'sandbox.revokeDir':
        return { supported: true, removed: true, directory: params?.directory, directories: [] };
      case 'session.list':
        return {
          items: [{
            sessionId: 's1',
            updatedAt: Date.now(),
            running: false,
            blank: false,
            cwd: '/tmp/work',
            agentAvailable: true,
            projections: { kind: 'sequenced', values: { title: 'Smoke' } },
          }, {
            sessionId: 's2',
            updatedAt: Date.now() - 1_000,
            running: false,
            blank: false,
            cwd: '/tmp/work',
            agentAvailable: true,
            projections: { kind: 'sequenced', values: { title: 'Other' } },
          }],
        };
      case 'commands.list':
        return { commands: [] };
      case 'model.catalog':
        return {
          default: { provider: 'p', model: 'm' },
          groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }, { id: 'm2', name: 'M2' }] }],
          capabilities: { sessionOnly: true, defaultWritable: true },
        };
      case 'session.selectModelOnly':
        this.modelSelection = params;
        return { selected: params, scope: 'session' };
      case 'model.setDefault':
        this.defaultModel = params;
        return { selected: params, scope: 'default' };
      case 'subagent.list':
        return { supported: false, items: [] };
      case 'btw.ask':
        return { answer: 'side answer', reasoning: 'brief thinking', provider: 'deepseek', model: 'flash' };
      case 'approval.review':
        return { verdict: 'allow', reason: 'within the test whitelist' };
      case 'approval.suggest':
        return { rule: { id: 'suggested-tests', tool: 'bash', commandPrefix: ['make', 'test'] }, reason: 'narrow' };
      case 'approval.respond':
        this.approvalOutcomes.push(params?.outcome);
        return { accepted: true };
      case 'job.list':
        return {
          jobs: [{
            id: 'j1',
            kind: 'bash',
            label: 'npm test',
            status: 'running',
            startedAt: Date.now(),
            output: { total: 0, earliest: 0 },
          }],
        };
      case 'session.presets':
        return {
          supported: true,
          defaultId: 'standard',
          presets: [
            { id: 'standard', name: 'Standard mode', description: 'General work', isDefault: true },
            { id: 'minimal', name: 'Minimal mode', description: 'Minimal', isDefault: false },
          ],
        };
      case 'session.create':
        return { sessionId: 's3', agentPreset: params?.agentPreset ?? null };
      case 'session.fork':
        return { sessionId: 'fork-1' };
      case 'session.archive':
        return { archivedSessionIds: [params?.sessionId] };
      case 'session.unarchive':
        return { archivedSessionIds: [] };
      case 'session.pin':
        return { pinnedSessionIds: [params?.sessionId] };
      case 'session.unpin':
        return { pinnedSessionIds: [] };
      default:
        return {};
    }
  }
  async activity() {}
  close() { this.closed = true; }
}

class ControlClient extends FakeClient {
  constructor() {
    super();
    this.host = {
      capabilities: ['subagent.children', 'subagent.continue', 'subagent.interrupt'],
      pluginVersion: '0.15.0',
    };
    this.control = [];
  }
  async request(method, params) {
    if (method === 'subagent.children') {
      return {
        supported: true,
        control: { continue: true, interrupt: true },
        items: [{
          id: 'child-1',
          parentId: 's1',
          depth: 1,
          mode: 'continuable',
          activity: 'running',
          label: 'Reviewer',
          parentActive: true,
          canContinue: true,
          canInterrupt: true,
        }],
      };
    }
    if (method === 'subagent.continue') {
      this.control.push(['continue', params]);
      return { supported: true, accepted: true, messageId: 'message-1' };
    }
    if (method === 'subagent.interrupt') {
      this.control.push(['interrupt', params]);
      return { supported: true, accepted: true };
    }
    return super.request(method, params);
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the app starts, opens a session, and survives slash autocomplete', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const before = {
    uncaught: process.listenerCount('uncaughtException'),
    rejection: process.listenerCount('unhandledRejection'),
    sigterm: process.listenerCount('SIGTERM'),
    stdinEnd: process.stdin.listenerCount('end'),
  };
  const clipboard = {
    useImage: true,
    delayMs: 0,
    image: { mediaType: 'image/png', data: 'YWJj', name: 'clipboard.png' },
    text: 'clipboard text',
  };
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    readClipboardImage: async () => {
      if (clipboard.delayMs > 0) await wait(clipboard.delayMs);
      if (!clipboard.useImage) throw new Error('clipboard does not contain an image');
      return clipboard.image;
    },
    readClipboardText: async () => clipboard.text,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    // A bare autolink has no separate label, and rows that are not message
    // bodies (reasoning, notes) must not contribute references.
    const bareRow = new AssistantRow('see https://example.com/bare');
    bareRow.finalize();
    app.rows.push(bareRow);
    const assistantRow = new AssistantRow('Read [x](https://example.com/x) and ![i](/tmp/i.png).');
    assistantRow.finalize();
    app.rows.push(assistantRow);
    app.rows.push(new ReasoningRow('thinking about https://example.com/hidden'));
    app.rows.push(new NoteRow('cannot open https://example.com/note'));

    // Herdr reporting is best-effort; the pane fallback for an untitled
    // session matches the header (short session id), and a failed open clears
    // the previous session's pane metadata.
    const metadata = [];
    app.herdr = {
      active: true,
      resync() { metadata.push('resync'); return true; },
      report(state, facts) { metadata.push(`report:${state}:${facts.sessionId}`); return true; },
      reportTitle(title) { metadata.push(`title:${title}`); return true; },
      release() { metadata.push('release'); return true; },
    };
    app.state.title = null;

    assert.ok(app.pendingQueuePanel, 'pending queue panel was built');
    assert.equal(app.queueManagerPanel, null);

    const input = tui.inputListeners[0];
    input('\x16'); // Ctrl+V
    await wait(30);
    assert.equal(app.pendingImages.length, 1, 'Ctrl+V attaches a clipboard image');
    app.editor.setText('send the image');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.pendingImages.length, 0, 'submitting a prompt clears its images');
    assert.ok(app.rows.some((row) => typeof row.text === 'string' && row.text.includes('[image]')), 'the sent row shows an image marker');
    app.pendingImages = [];
    clipboard.useImage = false;
    input('\x16');
    await wait(30);
    assert.match(app.editor.getText(), /clipboard text/, 'Ctrl+V falls back to clipboard text');
    app.editor.setText('');

    // A send while the clipboard read is still in flight waits for the image
    // instead of sending text only and leaving the image attached afterwards.
    clipboard.useImage = true;
    clipboard.delayMs = 30;
    input('\x16');
    app.editor.setText('race image');
    app.editor.handleInput('\r');
    await wait(80);
    assert.equal(app.pendingImages.length, 0, 'a racing paste is included and cleared');
    const imagePrompt = client.requestCalls.filter((call) => call.method === 'session.prompt').at(-1);
    assert.equal(imagePrompt.params.images.length, 1, 'the racing image reaches session.prompt');
    clipboard.delayMs = 0;
    input('\x1b[118;5:3u'); // Ctrl+V key release
    await wait(30);
    assert.equal(app.pendingImages.length, 0, 'a key-release event does not paste another image');

    assert.ok(metadata.length === 0 || metadata.at(-1).startsWith('title:'), 'herdr stub is quiet before frames');
    app.state.title = null;
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'snapshot',
        header: { cwd: '/tmp/work' },
        projections: {
          values: {
            title: 'Snapshot title',
            goal: { goal: { phase: 'complete', objective: 'done' } },
          },
        },
        records: [{
          type: 'event',
          event: {
            type: 'goal/change',
            data: { goal: { goal: { phase: 'active', objective: 'stale' } } },
          },
        }],
      },
    });
    assert.equal(app.state.goal.phase, 'complete', 'snapshot goal wins over stale history');
    assert.ok(metadata.some((entry) => entry === 'title:Snapshot title'), 'snapshot reports the real title');
    assert.ok(metadata.some((entry) => entry === 'report:idle:s1'), 'snapshot reports the session state');

    client.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event: { type: 'session/title', data: { title: 'Smoke session' } } },
    });
    assert.equal(app.state.title, 'Smoke session');
    assert.ok(metadata.some((entry) => entry === 'title:Smoke session'), 'title events update the pane title');

    app.state.title = null;
    app.state.subagent = true;
    client.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event: { type: 'job/settled', data: { jobId: 'j1', status: 'completed', label: 'done' } } },
    });
    assert.ok(metadata.some((entry) => entry === 'title:↳ session ' + 's1'.slice(0, 12)), 'untitled subagent uses the header fallback with the arrow');
    app.state.subagent = false;
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: {
          type: 'goal/change',
          data: {
            goal: {
              id: 'g1', revision: 1, phase: 'blocked', objective: 'Finish', maxGoalRounds: 10,
              blockedReason: { code: 'needs-input', message: 'Waiting for input' },
            },
            roundsStarted: 1,
          },
        },
      },
    });
    assert.equal(app.state.goal.phase, 'blocked');
    assert.match(app.activity.render(120).join('\n'), /goal blocked · Waiting for input/);

    let scrollsToEnd = 0;
    const scrollToEnd = app.transcript.scrollToEnd.bind(app.transcript);
    app.transcript.scrollToEnd = () => {
      scrollsToEnd += 1;
      scrollToEnd();
    };
    app.editor.setText('hello after scrolling up');
    app.editor.handleInput('\r');
    await wait(30);
    assert.ok(scrollsToEnd > 0, 'submitting returns the transcript to the live edge');

    app.editor.handleInput('/');
    await wait(50);

    assert.ok(app.pendingQueuePanel, 'slash autocomplete must not clobber the pending queue panel');
    assert.ok(tui.overlays.length > 0, 'slash opens an autocomplete overlay');

    app.inbox = normalizeInbox({
      'next-turn': [{
        id: 'q1',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'later prompt' }],
      }],
    });
    app.editor.cancelAutocomplete();
    app.editor.setText('/queue');
    app.editor.handleInput('\r');
    await wait(50);
    assert.ok(app.queueManagerPanel, 'queue manager opens');
    assert.ok(app.pendingQueuePanel, 'queue manager must not clobber the pending queue panel');
    assert.equal(app.modals.has('queue'), true, 'queue manager owns a modal slot');
    let queuePanel = app.queueManagerPanel;
    queuePanel.handleInput('e');
    await wait(20);
    assert.equal(app.modals.has('queueEdit'), true, 'queue edit opens a text prompt');
    const editPanel = app.modals.get('queueEdit').component;
    editPanel.input.setValue('edited prompt');
    editPanel.handleInput('\r');
    await wait(60);
    assert.ok(client.requests.includes('queue.update'), 'queue edit reaches the bridge');
    assert.equal(app.modals.has('queueEdit'), false);
    queuePanel = app.queueManagerPanel;
    assert.ok(queuePanel, 'queue manager reopens after editing');
    queuePanel.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('queue'), false, 'escape closes the queue slot');
    assert.equal(app.queueManagerPanel, null);

    app.editor.setText('/job');
    app.editor.handleInput('\r');
    await wait(50);
    assert.equal(app.modals.has('jobs'), true, 'jobs panel owns a modal slot');
    assert.ok(app.jobsPanel);
    app.jobsPanel.handleInput('\r');
    await wait(80);
    assert.equal(app.modals.has('jobOutput'), true, 'enter opens job output');
    app.modals.get('jobOutput').component.handleInput('d');
    await wait(20);
    assert.equal(app.modals.has('jobDetails'), true, 'job details open from output');
    app.modals.get('jobDetails').component.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('jobDetails'), false, 'job details close back to output');
    app.modals.get('jobOutput').component.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('jobOutput'), false, 'output closes back to jobs');
    app.jobsPanel.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('jobs'), false, 'escape closes the jobs slot');
    assert.equal(app.jobsPanel, null);

    app.editor.setText('/model p m2');
    app.editor.handleInput('\r');
    await wait(30);
    assert.deepEqual(client.modelSelection, { provider: 'p', model: 'm2' });
    assert.equal(app.state.model, 'm2');
    assert.equal(client.defaultModel, null, 'session switch leaves the default alone');

    app.editor.setText('/model default p m');
    app.editor.handleInput('\r');
    await wait(30);
    assert.deepEqual(client.defaultModel, { provider: 'p', model: 'm' });
    assert.equal(app.state.model, 'm2', 'default change leaves the session alone');

    app.editor.setText('/model');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.modals.has('picker'), true, 'model picker is open');
    const modelPanel = app.modals.get('picker').component.panel;
    assert.equal(modelPanel.title, 'Session model');
    modelPanel.handleInput('\t');
    assert.equal(modelPanel.title, 'Default model · new sessions');
    modelPanel.list.setSelectedIndex(1);
    modelPanel.handleInput('\r');
    await wait(30);
    assert.deepEqual(client.defaultModel, { provider: 'p', model: 'm2' }, 'default scope sets the default');
    assert.equal(app.state.model, 'm2', 'default scope leaves the session alone');
    assert.equal(app.modals.has('picker'), false, 'default selection closes the picker');

    const copies = [];
    app.writeClipboardText = async (text) => { copies.push(text); return true; };
    app.editor.setText('/links');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.modals.has('picker'), true, 'links picker opens');
    const linksPanel = app.modals.get('picker').component.panel;
    assert.match(linksPanel.hint, /c copy/u);
    assert.deepEqual(
      linksPanel.list.items.map((item) => item.label).slice(0, 3),
      [
        'link x · https://example.com/x',
        'image i · /tmp/i.png',
        'link https://example.com/bare',
      ],
      'reasoning and notes are ignored and autolinks are not labelled twice',
    );
    linksPanel.handleInput('c');
    await wait(20);
    assert.deepEqual(copies, ['https://example.com/x'], 'c copies without closing');
    assert.equal(app.modals.has('picker'), true, 'picker stays open after c');
    linksPanel.handleInput('\r');
    await wait(20);
    assert.equal(app.modals.has('picker'), false, 'enter copies and closes');
    app.editor.setText('/status');
    app.editor.handleInput('\r');
    await wait(50);
    assert.equal(app.modals.has('info'), true, 'status uses the info modal slot');
    app.modals.get('info').component.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('info'), false, 'info closes through its panel callback');

    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    assert.equal(app.modals.has('picker'), true, 'session picker uses the shared picker slot');
    app.modals.get('picker').component.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('picker'), false, 'escape closes the shared picker slot');

    // Drafts and pending images belong to the session that owned them.
    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    const firstPicker = app.modals.get('picker').component.panel;
    app.editor.setText('draft for s1');
    app.pendingImages = [{ name: 's1.png' }];
    const s2Item = firstPicker.list.items.find((item) => item.value === 's2');
    assert.ok(s2Item, 'second session is listed');
    firstPicker.list.onSelect(s2Item);
    await wait(80);
    assert.equal(app.state.sessionId, 's2');
    assert.equal(app.editor.getText(), '', 'another session gets its own empty draft');
    assert.equal(app.pendingImages.length, 0, 'images do not leak across sessions');

    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    const secondPicker = app.modals.get('picker').component.panel;
    app.editor.setText('draft for s2');
    const s1Item = secondPicker.list.items.find((item) => item.value === 's1');
    secondPicker.list.onSelect(s1Item);
    await wait(80);
    assert.equal(app.state.sessionId, 's1');
    assert.equal(app.editor.getText(), 'draft for s1', 'the original draft is restored');
    assert.equal(app.pendingImages[0]?.name, 's1.png', 'the original image is restored');

    // Session-picker lifecycle actions.
    client.requestCalls.length = 0;
    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    app.modals.get('picker').component.panel.handleInput('f');
    await wait(80);
    assert.ok(client.requestCalls.some((call) => call.method === 'session.fork'), 'f forks the selected session');
    assert.equal(app.state.sessionId, 'fork-1');

    client.requestCalls.length = 0;
    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    app.modals.get('picker').component.panel.handleInput('a');
    await wait(80);
    assert.ok(client.requestCalls.some((call) => call.method === 'session.archive'), 'a archives the selected session');

    client.requestCalls.length = 0;
    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    app.modals.get('picker').component.panel.handleInput('p');
    await wait(80);
    assert.ok(client.requestCalls.some((call) => call.method === 'session.pin'), 'p pins the selected session');

    // Preset disclosure and selection for new sessions.
    app.editor.setText('/session presets');
    app.editor.handleInput('\r');
    await wait(50);
    assert.equal(app.modals.has('info'), true, 'the preset roster opens the info panel');
    app.modals.get('info').component.handleInput('\x1b');
    await wait(20);

    app.editor.setText('/session preset minimal');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.newSessionPreset, 'minimal');

    client.requestCalls.length = 0;
    app.editor.setText('/session new /tmp/work');
    app.editor.handleInput('\r');
    await wait(80);
    const createCall = client.requestCalls.find((call) => call.method === 'session.create');
    assert.equal(createCall?.params?.agentPreset, 'minimal', 'new sessions use the chosen preset');

    app.editor.setText('/session');
    app.editor.handleInput('\r');
    await wait(50);
    const restoredPicker = app.modals.get('picker').component.panel;
    const s1Restore = restoredPicker.list.items.find((item) => item.value === 's1');
    restoredPicker.list.onSelect(s1Restore);
    await wait(80);
    assert.equal(app.state.sessionId, 's1', 'the picker reopens the original session');

    client.emit('interactive', {
      type: 'question',
      requestId: 'qq1',
      questions: [{ id: 'q1', question: 'Pick one', options: [{ label: 'A' }] }],
    });
    assert.equal(app.modals.has('interactive'), true, 'questions use the interactive modal slot');
    app.modals.get('interactive').component.handleInput('\x1b');
    await wait(40);
    assert.ok(client.requests.includes('interactive.detach'), 'question escape detaches instead of cancelling');
    assert.equal(client.requests.includes('question.cancel'), false);
    assert.equal(app.modals.has('interactive'), false, 'detached question releases the slot');

    client.emit('interactive', { type: 'approval', requestId: 'a1', toolName: 'bash', reason: 'test' });
    assert.equal(app.modals.has('interactive'), true, 'approvals use the interactive modal slot');
    client.emit('interactive-closed', { requestId: 'a1' });
    await wait(40);
    assert.equal(app.modals.has('interactive'), false, 'closing the request releases the slot');

    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"npm test"}' } },
      },
    });
    assert.ok(app.steps.group, 'tool calls start a step group');
    assert.equal(app.steps.rowFor('c1').status, 'running');
    assert.equal(app.currentTurnFold?.activityLabel, 'Running commands · npm test');
    assert.match(app.steps.group.render(100).join('\n'), /Running commands/);
    assert.doesNotMatch(app.steps.group.render(100).join('\n'), /\{"command"/, 'child details stay collapsed under Ctrl+O');
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: {
          type: 'tool/result',
          data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: '2 tests passed' }] } },
        },
      },
    });
    assert.equal(app.steps.rowFor('c1').status, 'done');
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c2', name: 'bash', arguments: '{"command":"npm run build"}' } },
      },
    });
    assert.equal(app.steps.group.rows.length, 2, 'consecutive tools share one step group');
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c3', name: 'read', arguments: '{"path":"README.md"}' } },
      },
    });
    assert.equal(app.steps.group.rows.length, 3, 'read tools stay in the step group');
    assert.match(app.steps.group.render(100).join('\n'), /Running commands and read files/);
    for (const [callId, text] of [['c2', 'built'], ['c3', 'README.md']]) {
      client.emit('frame', {
        sessionId: 's1',
        frame: {
          type: 'event',
          event: {
            type: 'tool/result',
            data: { message: { toolCallId: callId, content: [{ type: 'text', text }] } },
          },
        },
      });
    }
    client.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event: { type: 'step/end', data: {} } },
    });
    assert.match(app.steps.group.render(100).join('\n'), /Ran commands and read files/);
    assert.doesNotMatch(app.steps.group.render(100).join('\n'), /npm test/, 'finished groups collapse automatically');
    app.showCommandGroups = true;
    assert.match(app.steps.group.render(100).join('\n'), /npm test/, 'Ctrl+G expands completed groups');
    app.showCommandGroups = false;

    client.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event: { type: 'turn/end', time: Date.now(), data: { reason: { kind: 'complete' } } } },
    });
    const fold = [...app.turnFolds.values()].at(-1);
    assert.ok(fold, 'tool work creates one turn-level fold');
    assert.equal(fold.collapsed, true, 'completed work folds by default');
    const folded = app.document.render(100).join('\n');
    assert.match(folded, /Completed at/);
    assert.match(app.activity.render(200).join('\n'), /last completed/);
    assert.doesNotMatch(folded, /npm test/, 'collapsed turn hides command rows');
    fold.setCollapsed(false);
    app.showCommandGroups = true;
    const unfolded = app.document.render(100).join('\n');
    assert.match(unfolded, /npm test/, 'expanded turn shows command rows');

    app.editor.setText('/detail compact');
    app.editor.handleInput('\r');
    await wait(40);
    assert.equal(app.detailLevel, 'compact');
    assert.equal(fold.collapsed, true);
    app.editor.setText('/detail verbose');
    app.editor.handleInput('\r');
    await wait(40);
    assert.equal(app.detailLevel, 'verbose');
    assert.equal(fold.collapsed, false);
    assert.match(app.document.render(100).join('\n'), /npm test/);
    tui.inputListeners[0]('\x07');
    await wait(20);
    assert.equal(app.detailLevel, 'compact', 'Ctrl+G cycles the same detail levels');

    app.editor.setText('/btw where is the retry loop?');
    app.editor.handleInput('\r');
    await wait(80);
    assert.equal(app.modals.has('btw'), true, 'btw opens an overlay');
    const btw = app.modals.get('btw').component;
    assert.match(btw.render(100).join('\n'), /side answer/);
    assert.doesNotMatch(app.document.render(100).join('\n'), /side answer/, 'btw stays outside the transcript');
    btw.handleInput('\x1b');
    await wait(20);
    assert.equal(app.modals.has('btw'), false);
    app.editor.setText('/btw');
    app.editor.handleInput('\r');
    await wait(20);
    assert.equal(app.modals.has('btw'), true, 'bare /btw reopens the latest aside');
    app.modals.get('btw').component.handleInput('\x1b');

    app.rejectionHandler(new Error('smoke rejection'));
    assert.equal(app.quitting, false, 'a rejected UI callback must not quit the app');
    assert.ok(
      app.rows.some((row) => row.text?.includes('internal error: smoke rejection')),
      'the rejection is reported in the transcript',
    );
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
  assert.equal(tui.stopped, true);
  assert.equal(client.closed, true);
  assert.equal(process.listenerCount('uncaughtException'), before.uncaught);
  assert.equal(process.listenerCount('unhandledRejection'), before.rejection);
  assert.equal(process.listenerCount('SIGTERM'), before.sigterm);
  assert.equal(process.stdin.listenerCount('end'), before.stdinEnd);
});


test('continues and interrupts a subagent through commands and the picker', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new ControlClient();
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');

    app.editor.setText('/subagent continue child-1 hello');
    app.editor.handleInput('\r');
    await wait(80);
    assert.deepEqual(client.control.at(-1), ['continue', { childId: 'child-1', text: 'hello' }]);

    app.editor.setText('/subagent list');
    app.editor.handleInput('\r');
    await wait(80);
    assert.equal(app.modals.has('picker'), true, 'subagent picker opens');
    const picker = app.modals.get('picker').component.panel;
    picker.handleInput('c');
    await wait(40);
    assert.equal(app.modals.has('subagentContinue'), true, 'c opens the follow-up prompt');
    const followUp = app.modals.get('subagentContinue').component;
    followUp.input.setValue('more detail');
    followUp.handleInput('\r');
    await wait(80);
    assert.deepEqual(client.control.at(-1), ['continue', { childId: 'child-1', text: 'more detail' }]);
    assert.equal(app.modals.has('subagentContinue'), false);

    app.editor.setText('/subagent list');
    app.editor.handleInput('\r');
    await wait(80);
    app.modals.get('picker').component.panel.handleInput('x');
    await wait(40);
    assert.equal(app.modals.has('subagentConfirm'), true, 'x asks before stopping');
    assert.equal(client.control.filter((entry) => entry[0] === 'interrupt').length, 0);
    app.modals.get('subagentConfirm').component.handleInput('y');
    await wait(80);
    assert.deepEqual(client.control.at(-1), ['interrupt', { childId: 'child-1', parentSessionId: 's1' }]);
    assert.equal(app.modals.has('subagentConfirm'), false);

    app.editor.setText('/subagent interrupt child-1');
    app.editor.handleInput('\r');
    await wait(80);
    assert.equal(app.modals.has('subagentConfirm'), true, 'command interrupt asks first');
    app.modals.get('subagentConfirm').component.handleInput('n');
    await wait(40);
    assert.equal(app.modals.has('subagentConfirm'), false);
    assert.equal(client.control.filter((entry) => entry[0] === 'interrupt').length, 1, 'declining sends nothing');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
  assert.equal(tui.stopped, true);
  assert.equal(client.closed, true);
});


test('auto-resumes an interrupted turn on first attach and on reconnect', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  client.request = async (method, params) => {
    client.requests.push(method);
    client.requestCalls.push({ method, params });
    switch (method) {
      case 'session.list':
        return { items: [] };
      case 'commands.list':
        return { commands: [] };
      case 'session.open':
        return { sessionId: 's1' };
      case 'session.prompt':
        return { accepted: true };
      default:
        return {};
    }
  };
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');

    // The Host restarted during a turn: the snapshot replays a synthetic
    // turn/end with reason "interrupted".
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'snapshot',
        header: { cwd: '/tmp/work' },
        projections: { values: {} },
        records: [
          { type: 'event', event: { type: 'turn/start', data: { turn: 3 } } },
          { type: 'event', event: { type: 'turn/end', data: { turn: 3, reason: { kind: 'interrupted' } } } },
        ],
      },
    });
    await wait(80);
    assert.equal(app.state.reason, 'interrupted');
    const resume = client.requestCalls.find(
      (call) => call.method === 'session.prompt' && call.params?.requestId === 'attach-resume-s1-3',
    );
    assert.ok(resume, 'first attach resumes the interrupted turn through the idempotency key');
    assert.match(resume.params.text, /interrupted/iu);
    assert.equal(resume.params.mode, 'queue');

    // A second snapshot with the same interrupted turn must not resume again:
    // the requestId is already spent.
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'snapshot',
        header: { cwd: '/tmp/work' },
        projections: { values: {} },
        records: [
          { type: 'event', event: { type: 'turn/end', data: { turn: 3, reason: { kind: 'interrupted' } } } },
        ],
      },
    });
    await wait(80);
    const resumes = client.requestCalls.filter(
      (call) => call.params?.requestId === 'attach-resume-s1-3',
    );
    assert.equal(resumes.length, 1, 'the resume is one-shot per session turn');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
  assert.equal(tui.stopped, true);
});

test('retries reconnect after a failed attempt', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  let attempts = 0;
  client.reconnect = async () => {
    attempts += 1;
    throw new Error('host still down');
  };
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    client.emit('close');
    await wait(1_700);
    assert.ok(attempts >= 2, `expected retries after the first failure, saw ${attempts}`);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});


test('auto-approval allows a whitelisted call and asks for an unlisted one', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: {
      enabled: true,
      rules: [{ id: 'tests', tool: 'bash', commandPrefix: ['npm', 'test'] }],
    },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"npm test"}' } },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r1',
      toolName: 'bash',
      callId: 'c1',
      reason: 'run tests',
      displayReason: { zh: '允许运行测试' },
    });
    await wait(100);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.modals.has('interactive'), false);
    assert.equal(app.lastAutoApproval.action, 'allowed');

    app.editor.setText('/approvals suggest');
    app.editor.handleInput('\r');
    await wait(80);
    assert.equal(app.modals.has('confirm'), true, 'suggestion requires confirmation');
    assert.match(app.modals.get('confirm').component.render(80).join('\n'), /suggested-tests/);
    app.modals.get('confirm').component.handleInput('y');
    await wait(20);
    assert.equal(app.autoApproval.rules.some((rule) => rule.id === 'suggested-tests'), true);

    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c2', name: 'bash', arguments: '{"command":"rm -rf build"}' } },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r2',
      toolName: 'bash',
      callId: 'c2',
      reason: 'delete build',
      displayReason: { zh: '允许删除构建目录' },
    });
    await wait(50);
    assert.equal(app.modals.has('interactive'), true, 'unlisted call falls back to the human panel');
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.lastAutoApproval.action, 'skip');
    assert.equal(app.lastAutoApproval.reason, 'no-rule');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});


test('review mode auto-approves without an exact rule match', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: {
      enabled: true,
      mode: 'review',
      policy: 'allow commands that run tests or builds',
      maxAutoApprovals: 5,
    },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"make test"}' } },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r-review',
      toolName: 'bash',
      callId: 'c1',
      reason: 'run tests',
      displayReason: { zh: '允许运行测试' },
    });
    await wait(100);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.modals.has('interactive'), false);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});


test('auto-approval config commands toggle and add rules', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.editor.setText('/approvals on');
    app.editor.handleInput('\r');
    await wait(20);
    assert.equal(app.autoApproval.enabled, true);
    app.editor.setText('/approvals add {"id":"tests","tool":"bash","command":"^npm test"}');
    app.editor.handleInput('\r');
    await wait(20);
    assert.equal(app.autoApproval.rules.some((rule) => rule.id === 'tests'), true);
    app.editor.setText('/approvals remove tests');
    app.editor.handleInput('\r');
    await wait(20);
    assert.equal(app.autoApproval.rules.some((rule) => rule.id === 'tests'), false);
    app.editor.setText('/approvals off');
    app.editor.handleInput('\r');
    await wait(20);
    assert.equal(app.autoApproval.enabled, false);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});


function emitToolCall(client, callId, command) {
  client.emit('frame', {
    sessionId: 's1',
    frame: {
      type: 'event',
      event: { type: 'tool/call', data: { callId, name: 'bash', arguments: JSON.stringify({ command }) } },
    },
  });
}

function emitApproval(client, requestId, callId, reason = 'run tests') {
  client.emit('interactive', {
    type: 'approval',
    requestId,
    sessionId: 's1',
    toolName: 'bash',
    callId,
    reason,
    displayReason: { zh: '允许运行' },
  });
}

test('pressing s allows this session and the next matching call skips the panel', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(50);
    assert.equal(app.modals.has('interactive'), true);
    const panel = app.modals.get('interactive').component;
    panel.handleInput('s');
    await wait(50);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.modals.has('interactive'), false);
    assert.equal(app.sessionAllowRules.length, 1);
    assert.deepEqual(client.sessionAllowRequests, [{ tool: 'bash', commandPrefix: ['npm', 'test'] }]);
    assert.match(
      stripTerminalSequences(panel.render(100).join('\n')),
      /this session would allow bash · npm test/,
    );

    emitToolCall(client, 'c2', 'npm test -- --watch');
    emitApproval(client, 'r2', 'c2');
    await wait(50);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once', 'allowed-once']);
    assert.equal(app.modals.has('interactive'), false, 'the mirrored rule skips the approval panel');

    emitToolCall(client, 'c3', 'rm -rf build');
    emitApproval(client, 'r3', 'c3', 'delete build');
    await wait(50);
    assert.equal(app.modals.has('interactive'), true, 'an unrelated command still asks');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('pressing a previews and appends the durable rule before allowing', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(50);
    app.modals.get('interactive').component.handleInput('a');
    await wait(20);
    assert.equal(app.modals.has('confirm'), true);
    const preview = stripTerminalSequences(app.modals.get('confirm').component.render(100).join('\n'));
    assert.match(preview, /session-bash-npm-test/);
    app.modals.get('confirm').component.handleInput('y');
    await wait(50);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.autoApproval.enabled, true);
    assert.equal(app.autoApproval.rules.some((rule) => rule.id === 'session-bash-npm-test'), true);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('pressing r rejects and immediately offers a guidance note', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    emitToolCall(client, 'c2', 'npm run build');
    emitApproval(client, 'r2', 'c2');
    await wait(50);
    app.modals.get('interactive').component.handleInput('r');
    await wait(50);
    assert.deepEqual(client.approvalOutcomes, ['rejected']);
    assert.equal(app.modals.has('rejectNote'), true);
    assert.equal(app.modals.has('interactive'), false, 'the queued approval waits behind the note');
    const note = app.modals.get('rejectNote').component;
    note.input.setValue('use pnpm test instead');
    note.handleInput('\r');
    await wait(50);
    assert.equal(app.modals.has('rejectNote'), false);
    assert.equal(app.modals.has('interactive'), true, 'the queued approval resumes after the note');
    const prompt = client.requestCalls.find((call) => call.method === 'session.prompt');
    assert.equal(prompt.params.text, 'use pnpm test instead');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('pressing w grants the outside target directory and allows the call', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.state.permission = 'workspace-write';
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: {
          type: 'tool/call',
          data: {
            callId: 'c1',
            name: 'edit',
            arguments: JSON.stringify({ file_path: '/definitely-outside/a.txt', old_string: 'a', new_string: 'b' }),
          },
        },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r1',
      sessionId: 's1',
      toolName: 'edit',
      callId: 'c1',
      reason: 'edit a log outside the workspace',
    });
    await wait(50);
    const panel = app.modals.get('interactive').component;
    assert.match(stripTerminalSequences(panel.render(100).join('\n')), /\[w\] allow dir/);
    panel.handleInput('w');
    await wait(50);
    assert.deepEqual(
      client.requestCalls.filter((call) => call.method === 'sandbox.allowDir').map((call) => call.params),
      [{ directory: '/definitely-outside' }],
    );
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.modals.has('interactive'), false);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('the sandbox command lists, grants and revokes session writable roots', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.editor.setText('/sandbox dirs');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.modals.has('info'), true);
    const info = stripTerminalSequences(app.modals.get('info').component.render(100).join('\n'));
    assert.match(info, /Session writable roots/);
    assert.match(info, /\/work\/\.cache/);
    app.modals.get('info').component.onClose();
    await wait(20);

    app.editor.setText('/sandbox allow-dir /tmp/extra');
    app.editor.handleInput('\r');
    await wait(30);
    assert.deepEqual(
      client.requestCalls.filter((call) => call.method === 'sandbox.allowDir').map((call) => call.params),
      [{ directory: '/tmp/extra' }],
    );

    app.editor.setText('/sandbox revoke-dir /tmp/extra');
    app.editor.handleInput('\r');
    await wait(30);
    assert.deepEqual(
      client.requestCalls.filter((call) => call.method === 'sandbox.revokeDir').map((call) => call.params),
      [{ directory: '/tmp/extra' }],
    );

    app.editor.setText('/sandbox');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(app.modals.has('info'), true, '/sandbox with no argument lists roots');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('an older Host keeps session rules terminal-only and explains missing sandbox routes', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  client.host.capabilities = ['session.fork'];
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(50);
    app.modals.get('interactive').component.handleInput('s');
    await wait(50);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
    assert.equal(app.sessionAllowRules.length, 1);
    assert.deepEqual(client.sessionAllowRequests, [], 'no mirror route on an older Host');

    app.editor.setText('/sandbox dirs');
    app.editor.handleInput('\r');
    await wait(30);
    assert.equal(client.requestCalls.some((call) => call.method === 'sandbox.dirs'), false);
    assert.equal(app.modals.has('info'), false);
    assert.equal(
      app.rows.some((row) => typeof row.text === 'string' && /does not expose session writable roots/.test(row.text)),
      true,
    );
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('a background child approval never exposes parent-session actions', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.state.permission = 'workspace-write';
    client.emit('frame', {
      sessionId: 'child-1',
      frame: {
        type: 'event',
        event: {
          type: 'tool/call',
          data: {
            callId: 'c1',
            name: 'edit',
            arguments: JSON.stringify({ file_path: '/definitely-outside/a.txt', old_string: 'a', new_string: 'b' }),
          },
        },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r1',
      sessionId: 'child-1',
      toolName: 'edit',
      callId: 'c1',
      reason: 'a background fork writes outside',
    });
    await wait(50);
    const panel = app.modals.get('interactive').component;
    const rendered = stripTerminalSequences(panel.render(100).join('\n'));
    assert.doesNotMatch(rendered, /\[s\]/);
    assert.doesNotMatch(rendered, /\[a\]/);
    assert.doesNotMatch(rendered, /\[r\]/);
    assert.doesNotMatch(rendered, /\[w\]/);
    assert.equal(panel.onSessionAllow, undefined, 'no rule may attach to the parent session');
    assert.equal(panel.onAlwaysAllow, undefined);
    assert.equal(panel.onRejectNote, undefined);
    assert.equal(panel.onRegisterDir, undefined);
    assert.equal(panel.handlePanelInput('s'), false);
    assert.equal(panel.handlePanelInput('a'), false);
    assert.equal(panel.handlePanelInput('r'), false);
    assert.equal(panel.handlePanelInput('w'), false);
    assert.deepEqual(client.sessionAllowRequests, []);
    assert.equal(client.requestCalls.some((call) => call.method === 'sandbox.allowDir'), false);
    panel.handleInput('y');
    await wait(30);
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('review mode does not offer the durable always-allow action', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: true, mode: 'review', policy: '' },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(50);
    assert.equal(app.modals.has('interactive'), true, 'an empty review policy falls back to the panel');
    const panel = app.modals.get('interactive').component;
    const rendered = stripTerminalSequences(panel.render(100).join('\n'));
    assert.match(rendered, /\[s\] session/);
    assert.doesNotMatch(rendered, /\[a\] always/);
    assert.equal(panel.handlePanelInput('a'), false);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('a repeated s or w key press is inert while its RPC is in flight', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(50);
    const panel = app.modals.get('interactive').component;
    panel.handleInput('s');
    panel.handleInput('s');
    await wait(50);
    assert.equal(client.sessionAllowRequests.length, 1, 'the second s is ignored');
    assert.deepEqual(client.approvalOutcomes, ['allowed-once']);

    app.state.permission = 'workspace-write';
    client.emit('frame', {
      sessionId: 's1',
      frame: {
        type: 'event',
        event: {
          type: 'tool/call',
          data: {
            callId: 'c2',
            name: 'edit',
            arguments: JSON.stringify({ file_path: '/definitely-outside/a.txt', old_string: 'a', new_string: 'b' }),
          },
        },
      },
    });
    client.emit('interactive', {
      type: 'approval',
      requestId: 'r2',
      sessionId: 's1',
      toolName: 'edit',
      callId: 'c2',
      reason: 'outside write',
    });
    await wait(50);
    const filePanel = app.modals.get('interactive').component;
    filePanel.handleInput('w');
    filePanel.handleInput('w');
    await wait(50);
    assert.equal(
      client.requestCalls.filter((call) => call.method === 'sandbox.allowDir').length,
      1,
      'the second w is ignored',
    );
    assert.deepEqual(client.approvalOutcomes, ['allowed-once', 'allowed-once']);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

class StreamingBtwClient extends FakeClient {
  constructor() {
    super();
    this.btwParams = null;
    this.btwResult = Promise.withResolvers();
  }
  async request(method, params) {
    if (method === 'btw.ask') {
      this.btwParams = params;
      this.requests.push(method);
      this.requestCalls.push({ method, params });
      return this.btwResult.promise;
    }
    return super.request(method, params);
  }
}

test('btw streams into the card and replays the previous answer as side-thread context', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 30 };
  const tui = new FakeTui(terminal);
  const client = new StreamingBtwClient();
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.editor.setText('/btw why?');
    app.editor.handleInput('\r');
    await wait(20);
    const panel = app.modals.get('btw').component;
    assert.equal(client.btwParams.question, 'why?');
    assert.deepEqual(client.btwParams.history, []);
    client.emit('btw', { type: 'btw', phase: 'delta', requestId: client.btwParams.requestId, text: 'partial ' });
    await wait(10);
    assert.match(stripTerminalSequences(panel.render(100).join('\n')), /partial/);
    client.btwResult.resolve({ answer: 'final answer', reasoning: 'r', provider: 'p', model: 'm' });
    for (let attempt = 0; attempt < 50 && panel.entry.status !== 'done'; attempt += 1) await wait(5);
    assert.equal(panel.entry.status, 'done');
    assert.match(stripTerminalSequences(panel.render(100).join('\n')), /final answer/);

    panel.handleInput('F');
    await wait(10);
    assert.equal(app.btwFullscreen, true);
    assert.equal(app.modals.get('btw').options.width, '100%');
    assert.match(stripTerminalSequences(panel.render(100).join('\n')), /F windowed/);

    panel.handleInput(' ');
    app.editor.setText('/btw and then?');
    app.editor.handleInput('\r');
    for (let attempt = 0; attempt < 50 && client.btwParams.question !== 'and then?'; attempt += 1) await wait(5);
    assert.equal(client.btwParams.history.length, 1);
    assert.equal(client.btwParams.history[0].question, 'why?');
    assert.equal(client.btwParams.history[0].answer, 'final answer');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

class ForkBtwClient extends FakeClient {
  constructor() {
    super();
    this.host = { ...this.host, capabilities: ['btw.fork', 'session.fork'] };
    this.forkParams = null;
    this.sessionForked = false;
  }
  async request(method, params) {
    if (method === 'btw.fork') {
      this.forkParams = params;
      return { supported: true, childId: 'child-btw', name: 'btw-1' };
    }
    if (method === 'session.fork') {
      this.sessionForked = true;
    }
    return super.request(method, params);
  }
}

test('f starts a background fork without leaving the current session', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 30 };
  const tui = new FakeTui(terminal);
  const client = new ForkBtwClient();
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    app.editor.setText('/btw where?');
    app.editor.handleInput('\r');
    await wait(30);
    const panel = app.modals.get('btw').component;
    panel.handleInput('f');
    for (let attempt = 0; attempt < 50 && client.forkParams === null; attempt += 1) await wait(5);
    for (let attempt = 0; attempt < 50 && app.modals.has('btw'); attempt += 1) await wait(5);
    assert.equal(client.forkParams.question, 'where?');
    assert.equal(client.forkParams.answer, 'side answer');
    assert.equal(client.sessionForked, false, 'a background fork must not switch sessions');
    assert.equal(app.state.sessionId, 's1');
    assert.equal(app.modals.has('btw'), false);
    assert.ok(app.rows.some((row) => row.text?.includes('btw fork started')), 'the fork is announced in the transcript');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('surfaces the provider failure instead of the generic attempt notice', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, { session: 's1', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    const emit = (event) => client.emit('frame', {
      sessionId: 's1',
      frame: { type: 'event', event },
    });
    const quota = {
      message: 'Insufficient Balance (request_id: 5b11d0d5)',
      code: 'ACCOUNT_QUOTA',
      status: 402,
    };
    emit({ type: 'turn/start', data: { turn: 1 } });
    emit({
      type: 'assistant/attempt',
      data: {
        turn: 1,
        step: 1,
        stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: quota } } }],
      },
    });
    assert.doesNotMatch(
      stripTerminalSequences(app.document.render(200).join('\n')),
      /an assistant attempt ended without committing a message/u,
    );
    emit({ type: 'turn/end', time: Date.now(), data: { turn: 1, reason: { kind: 'error', error: quota } } });
    const transcript = stripTerminalSequences(app.document.render(200).join('\n'));
    assert.match(transcript, /turn failed: Insufficient Balance \(request_id: 5b11d0d5\)/u);
    assert.match(transcript, /ACCOUNT_QUOTA/u);
    assert.match(stripTerminalSequences(app.activity.render(300).join('\n')), /turn failed · Insufficient Balance/u);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('passes the cache root to session.open', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, { session: 's1', cacheRoot: '@session', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    const opened = client.requestCalls.find((call) => call.method === 'session.open');
    assert.equal(opened?.params?.cacheRoot, '@session');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('notes once when the host disables an explicit cache root', async () => {
  class NullCacheRootClient extends FakeClient {
    async request(method, params) {
      if (method === 'session.open') {
        this.requests.push(method);
        this.requestCalls.push({ method, params });
        return { sessionId: String(params?.sessionId ?? ''), cacheRoot: null };
      }
      return super.request(method, params);
    }
  }

  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 30 };
  const tui = new FakeTui(terminal);
  const client = new NullCacheRootClient();
  const app = new AttachApp(client, { session: 's1', cacheRoot: '@session', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    const transcript = stripTerminalSequences(app.document.render(100).join('\n'));
    assert.match(transcript, /cache root not applied/u);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('ignores a superseded open when deciding the cache-root notice', async () => {
  class SupersededClient extends FakeClient {
    async request(method, params) {
      if (method === 'session.open') {
        this.requests.push(method);
        this.requestCalls.push({ method, params });
        return { sessionId: String(params?.sessionId ?? ''), applied: false, cacheRoot: null };
      }
      return super.request(method, params);
    }
  }

  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 30 };
  const tui = new FakeTui(terminal);
  const client = new SupersededClient();
  const app = new AttachApp(client, { session: 's1', cacheRoot: '@session', logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    // Let the open response and any notice settle before asserting the absence.
    await wait(20);
    const transcript = stripTerminalSequences(app.document.render(100).join('\n'));
    assert.doesNotMatch(transcript, /cache root not applied/u);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('remote mode shows an ssh badge and disables /desktop', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@example.com',
    logPath: 'off',
    terminal,
    tui,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    const header = stripTerminalSequences(app.header.render(120).join('\n'));
    assert.match(header, /ssh:user@example\.com/u);

    app.editor.setText('/desktop');
    app.editor.handleInput('\r');
    await wait(40);
    assert.equal(
      app.rows.some((row) => typeof row.text === 'string' && /remote session cannot focus local DSH Desktop/u.test(row.text)),
      true,
    );
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('a timed-out heartbeat forces a remote reconnect', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  let failNextActivity = false;
  client.activity = async () => {
    if (!failNextActivity) return;
    failNextActivity = false;
    throw Object.assign(new Error('activity timed out'), { code: 'attach/timeout' });
  };
  let reconnects = 0;
  client.reconnect = async () => {
    reconnects += 1;
    await wait(100);
  };
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@example.com',
    logPath: 'off',
    terminal,
    tui,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    failNextActivity = true;
    assert.equal(typeof app.heartbeat?._onTimeout, 'function', 'the heartbeat interval is active');
    app.heartbeat._onTimeout();
    await wait(30);
    assert.equal(
      app.rows.some((row) => typeof row.text === 'string' && /stopped answering; reconnecting/u.test(row.text)),
      true,
    );
    const deadline = Date.now() + 1_500;
    while (reconnects === 0 && Date.now() < deadline) await wait(10);
    assert.ok(reconnects >= 1, 'a stale heartbeat triggered reconnect');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('reconnect re-syncs session allow rules and tracked writable roots', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  let reconnects = 0;
  client.reconnect = async () => {
    reconnects += 1;
  };
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@example.com',
    logPath: 'off',
    terminal,
    tui,
    autoApprove: { enabled: false, mode: 'rules', rules: [] },
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');

    emitToolCall(client, 'c1', 'npm test');
    emitApproval(client, 'r1', 'c1');
    await wait(40);
    app.modals.get('interactive').component.handleInput('s');
    await wait(50);
    assert.equal(app.sessionAllowRules.length, 1);
    assert.equal(client.sessionAllowRequests.length, 1);

    app.editor.setText('/sandbox allow-dir /tmp/extra');
    app.editor.handleInput('\r');
    await wait(40);
    assert.equal(
      client.requestCalls.filter((call) => call.method === 'sandbox.allowDir').length,
      1,
    );

    client.emit('close', new Error('network drop'));
    const deadline = Date.now() + 2_500;
    while ((reconnects === 0 || client.sessionAllowRequests.length < 2) && Date.now() < deadline) {
      await wait(10);
    }
    assert.equal(reconnects, 1);
    assert.equal(client.sessionAllowRequests.length, 2, 'the session rule was re-mirrored');
    assert.deepEqual(client.sessionAllowRequests[1], { tool: 'bash', commandPrefix: ['npm', 'test'] });
    const allowDirCalls = client.requestCalls.filter((call) => call.method === 'sandbox.allowDir');
    assert.equal(allowDirCalls.length, 2, 'the tracked writable root was re-granted');
    assert.deepEqual(allowDirCalls[1].params, { directory: '/tmp/extra' });
    assert.deepEqual([...(app.sessionWritableRoots.get('s1') ?? [])], ['/tmp/extra']);
    assert.deepEqual([...app.sandboxRoots], ['/tmp/extra']);
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('remote reconnect uses the SSH options and stops on a fatal auth error', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const optionsSeen = [];
  let attempts = 0;
  client.reconnect = async (options) => {
    attempts += 1;
    optionsSeen.push(options);
    throw Object.assign(new Error('Permission denied (publickey).'), { code: 'attach/ssh-auth' });
  };
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@example.com',
    sshOpts: ['-o', 'StrictHostKeyChecking=accept-new'],
    remoteBin: '/opt/dsh-attach',
    logPath: 'off',
    terminal,
    tui,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    client.emit('close', new Error('network drop'));
    const deadline = Date.now() + 3_000;
    while (attempts === 0 && Date.now() < deadline) await wait(10);
    assert.equal(attempts, 1);
    await wait(1_800);
    assert.equal(attempts, 1, 'a fatal auth error is not retried');
    assert.equal(optionsSeen[0].timeoutMs, 15_000);
    assert.equal(optionsSeen[0].ssh, 'user@example.com');
    assert.deepEqual(optionsSeen[0].sshOpts, ['-o', 'StrictHostKeyChecking=accept-new']);
    assert.equal(optionsSeen[0].remoteBin, '/opt/dsh-attach');
    assert.equal(optionsSeen[0].batchMode, false);
    const transcript = stripTerminalSequences(app.document.render(100).join('\n'));
    assert.match(transcript, /authentication failed.*automatic reconnect stopped/u);
    assert.equal(app.reconnectFatal?.code, 'attach/ssh-auth');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('remote sessions never send the local cwd to the Host', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@example.com',
    logPath: 'off',
    terminal,
    tui,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    app.editor.setText('/new');
    app.editor.handleInput('\r');
    await wait(60);
    const creates = client.requestCalls.filter((call) => call.method === 'session.create');
    assert.equal(creates.length, 1);
    assert.equal('cwd' in creates[0].params, false, 'remote default cwd is decided by the Host');

    app.editor.setText('/new ~/remote/work');
    app.editor.handleInput('\r');
    await wait(60);
    const explicit = client.requestCalls.filter((call) => call.method === 'session.create').at(-1);
    assert.equal(explicit.params.cwd, '~/remote/work', 'remote paths are not expanded locally');
  } finally {
    app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('remote alias shows a concise header and reattach hint', async () => {
  const previousMouse = process.env.DSH_ATTACH_NO_MOUSE;
  const previousHint = process.env.DSH_ATTACH_NO_EXIT_HINT;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  delete process.env.DSH_ATTACH_NO_EXIT_HINT;
  const terminal = { columns: 100, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    ssh: 'user@localhost',
    remoteAlias: 'win',
    sshOpts: ['-p2233'],
    remoteBin: 'C:/bin/dsh-attach.cmd',
    profile: 'desktop',
    logPath: 'off',
    terminal,
    tui,
  });
  const writes = [];
  const originalWrite = process.stderr.write;
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100 && app.state.sessionId !== 's1'; attempt += 1) await wait(5);
    assert.equal(app.state.sessionId, 's1');
    const header = stripTerminalSequences(app.header.render(120).join('\n'));
    assert.match(header, /ssh:win/u);
    assert.doesNotMatch(header, /ssh:user@localhost/u);

    Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
    process.stderr.write = (chunk) => {
      writes.push(String(chunk));
      return true;
    };
    app.quit('command');
    await running;
    const hint = writes.join('');
    assert.match(hint, /Reattach with:\n  dsh-attach --remote win --reattach s1\n/u);
    assert.doesNotMatch(hint, /--ssh-opt/u);
    assert.doesNotMatch(hint, /--remote-bin/u);
  } finally {
    process.stderr.write = originalWrite;
    if (ttyDescriptor === undefined) delete process.stderr.isTTY;
    else Object.defineProperty(process.stderr, 'isTTY', ttyDescriptor);
    if (!app.quitting) app.quit('test');
    await running;
    if (previousMouse === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previousMouse;
    if (previousHint === undefined) delete process.env.DSH_ATTACH_NO_EXIT_HINT;
    else process.env.DSH_ATTACH_NO_EXIT_HINT = previousHint;
  }
});

test('--allow-dir grants the first opened session before its prompt', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  const app = new AttachApp(client, {
    session: 's1',
    allowDirs: ['/shared', '/cache'],
    prompt: 'work',
    logPath: 'off',
    terminal,
    tui,
  });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100
      && !client.requestCalls.some((call) => call.method === 'session.prompt'); attempt += 1) {
      await wait(5);
    }
    const methods = client.requestCalls.map((call) => call.method);
    const grants = client.requestCalls.filter((call) => call.method === 'sandbox.allowDir');
    assert.deepEqual(grants.map((call) => call.params.directory), ['/shared', '/cache']);
    const openIndex = methods.indexOf('session.open');
    const firstGrant = methods.indexOf('sandbox.allowDir');
    const promptIndex = methods.indexOf('session.prompt');
    assert.ok(openIndex >= 0 && openIndex < firstGrant, 'grants follow the session open');
    assert.ok(firstGrant < promptIndex, 'grants precede the prompt');
    assert.ok(app.sandboxRoots.has('/shared') && app.sandboxRoots.has('/cache'));
    assert.deepEqual(app.startupWritableRoots, [], 'startup roots are consumed once');
  } finally {
    if (!app.quitting) app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});

test('--allow-dir warns and drops the roots on a Host without sandbox.roots', async () => {
  const previous = process.env.DSH_ATTACH_NO_MOUSE;
  process.env.DSH_ATTACH_NO_MOUSE = '1';
  const terminal = { columns: 80, rows: 24 };
  const tui = new FakeTui(terminal);
  const client = new FakeClient();
  client.host = { capabilities: ['session.fork'], pluginVersion: '2026.1112.0920' };
  const app = new AttachApp(client, { session: 's1', allowDirs: ['/shared'], logPath: 'off', terminal, tui });
  const running = app.run();
  try {
    for (let attempt = 0; attempt < 100
      && (app.state.sessionId !== 's1' || app.startupWritableRoots.length > 0); attempt += 1) {
      await wait(5);
    }
    assert.equal(app.state.sessionId, 's1');
    assert.equal(client.requestCalls.some((call) => call.method === 'sandbox.allowDir'), false);
    assert.deepEqual(app.startupWritableRoots, []);
    assert.ok(
      app.rows.some((row) => typeof row.text === 'string' && row.text.includes('cannot register --allow-dir roots')),
      'the unsupported Host produces a warning note',
    );
  } finally {
    if (!app.quitting) app.quit('test');
    await running;
    if (previous === undefined) delete process.env.DSH_ATTACH_NO_MOUSE;
    else process.env.DSH_ATTACH_NO_MOUSE = previous;
  }
});
