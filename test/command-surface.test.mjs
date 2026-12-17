import assert from 'node:assert/strict';
import test from 'node:test';

import {
  executeLocalCommand,
  LOCAL_COMMAND_REGISTRY,
} from '../lib/client/local-commands.js';
import {
  hintAlternatives,
  localCommandItems,
} from '../lib/client/command-catalog.js';

/** Completion kinds the local command registry may declare. */
const COMPLETION_KINDS = Object.freeze([
  'session-id',
  'preset-id',
  'job-id',
  'subagent-id',
  'skill-name',
  'static',
  'model',
  'detail-level',
  'permission-preset',
]);

function fakeClient() {
  return {
    async request(method) {
      switch (method) {
        case 'session.list': return { items: [] };
        case 'workspace.list': return { archivedSessionIds: [] };
        case 'job.list': return { jobs: [] };
        case 'subagent.list': return { supported: true, items: [] };
        case 'skill.list': return { skills: [] };
        case 'session.presets': return { supported: true, presets: [] };
        case 'model.catalog': return { groups: [] };
        case 'permission.catalog':
          return {
            supported: true,
            catalog: { options: [{ value: 'workspace-write', name: 'workspace-write' }], defaultOptions: [], defaultPreset: 'workspace-write' },
          };
        default: return {};
      }
    },
  };
}

/** Context that records every handler invocation without doing any work. */
function recordingContext() {
  const calls = [];
  const handlers = {};
  const context = new Proxy(handlers, {
    get(target, property) {
      if (typeof property !== 'string') return undefined;
      if (target[property] === undefined) {
        target[property] = (...args) => calls.push([property, ...args]);
      }
      return target[property];
    },
  });
  return { calls, context };
}

const visibleCommands = () => Object.values(LOCAL_COMMAND_REGISTRY)
  .filter((entry) => entry.visible !== false);

test('grouped hints list exactly the declared subcommands', () => {
  for (const entry of visibleCommands()) {
    if (entry.subcommands === undefined) continue;
    const alternatives = hintAlternatives(entry.argumentHint);
    assert.ok(Array.isArray(alternatives), `${entry.name} hint is a bracket list`);
    assert.deepEqual(
      alternatives.map((part) => part.split(/\s+/u)[0]),
      Object.keys(entry.subcommands),
      `${entry.name} hint order`,
    );
    for (const subcommand of Object.values(entry.subcommands)) {
      const part = alternatives.find((candidate) => candidate.split(/\s+/u)[0] === subcommand.name);
      const expected = subcommand.argumentHint === undefined
        ? subcommand.name
        : `${subcommand.name} ${subcommand.argumentHint}`;
      assert.equal(part, expected, `${entry.name} ${subcommand.name} hint`);
      for (const alias of subcommand.aliases ?? []) {
        assert.ok(
          !alternatives.some((candidate) => candidate.split(/\s+/u)[0] === alias),
          `${entry.name} hides alias ${alias}`,
        );
      }
    }
  }
});

test('grouped completion offers exactly the declared subcommands', async () => {
  const items = localCommandItems(fakeClient(), { sessionId: 's1' });
  for (const entry of visibleCommands()) {
    if (entry.subcommands === undefined) continue;
    const item = items.find((candidate) => candidate.name === entry.name);
    assert.equal(typeof item?.getArgumentCompletions, 'function', `${entry.name} completion`);
    const expected = Object.values(entry.subcommands).map((subcommand) => (
      subcommand.argumentHint === undefined ? subcommand.name : `${subcommand.name} `
    ));
    const values = (await item.getArgumentCompletions('')).map((suggestion) => suggestion.value);
    assert.deepEqual(values, expected, `${entry.name} completion values`);
  }
});

test('completion specs use known kinds and point at their subcommand', () => {
  for (const entry of visibleCommands()) {
    if (entry.completion !== undefined) {
      assert.ok(COMPLETION_KINDS.includes(entry.completion.kind), `${entry.name}: ${entry.completion.kind}`);
    }
    for (const subcommand of Object.values(entry.subcommands ?? {})) {
      const spec = subcommand.completion;
      if (spec === undefined) continue;
      assert.ok(COMPLETION_KINDS.includes(spec.kind), `${entry.name} ${subcommand.name}: ${spec.kind}`);
      if (spec.valuePrefix !== undefined) {
        assert.equal(spec.valuePrefix.split(/\s+/u)[0], subcommand.name, `${entry.name} ${subcommand.name} value prefix`);
      }
      if (spec.kind === 'static') {
        assert.ok(Array.isArray(spec.items) && spec.items.length > 0, `${entry.name} ${subcommand.name} static items`);
      }
    }
  }
});

test('every advertised word and alias dispatches', async () => {
  for (const entry of visibleCommands()) {
    const words = [];
    for (const subcommand of Object.values(entry.subcommands ?? {})) {
      words.push(subcommand.name, ...(subcommand.aliases ?? []));
    }
    if (entry.completion?.kind === 'detail-level') {
      words.push(...(hintAlternatives(entry.argumentHint) ?? []));
    }
    for (const word of words) {
      const { calls, context } = recordingContext();
      const line = `/${entry.name} ${word}`;
      assert.equal(await executeLocalCommand(line, context), true, line);
      assert.ok(calls.length > 0, `${line} reached a handler`);
    }
  }
});

test('entry completion reflects the declared hint or dynamic source', async () => {
  const items = localCommandItems(fakeClient(), { sessionId: 's1' });
  const detail = items.find((item) => item.name === 'detail');
  assert.deepEqual(
    (await detail.getArgumentCompletions('')).map((suggestion) => suggestion.value),
    hintAlternatives(LOCAL_COMMAND_REGISTRY.detail.argumentHint),
  );
  const permission = items.find((item) => item.name === 'permission');
  assert.ok((await permission.getArgumentCompletions('')).length > 0);
  const resume = items.find((item) => item.name === 'resume');
  assert.deepEqual(await resume.getArgumentCompletions(''), []);
  const model = items.find((item) => item.name === 'model');
  assert.deepEqual((await model.getArgumentCompletions('')).map((suggestion) => suggestion.value), ['default']);
});
