import assert from 'node:assert/strict';
import test from 'node:test';

import { modelPickerItems } from '../lib/client/model-picker.js';

test('creates one row per reasoning effort and marks the default', () => {
  const items = modelPickerItems({
    groups: [{
      id: 'deepseek',
      models: [{
        id: 'chat',
        name: 'Chat',
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low effort' },
            { id: 'high', name: 'High effort', description: 'Best answers' },
          ],
          defaultEffort: 'high',
        },
      }],
    }],
  });

  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.label), [
    'deepseek/chat · High effort (default)',
    'deepseek/chat · Low effort',
  ]);
  assert.deepEqual(JSON.parse(items[0].value), {
    provider: 'deepseek',
    model: 'chat',
    reasoningEffort: 'high',
  });
});

test('falls back to the effort id when a name is missing', () => {
  const items = modelPickerItems({
    groups: [{
      id: 'deepseek',
      models: [{
        id: 'chat',
        name: 'Chat',
        reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' },
      }],
    }],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].label, 'deepseek/chat · low (default)');
});

test('keeps a single row for models without efforts', () => {
  const items = modelPickerItems({
    groups: [{ id: 'p', models: [{ id: 'm', name: 'Model' }] }],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].label, 'p/m');
  assert.deepEqual(JSON.parse(items[0].value), { provider: 'p', model: 'm' });
});

test('tolerates an empty or malformed catalog', () => {
  assert.deepEqual(modelPickerItems({}), []);
  assert.deepEqual(modelPickerItems(null), []);
  assert.deepEqual(modelPickerItems({ groups: [{ models: [{}] }] }), []);
});
