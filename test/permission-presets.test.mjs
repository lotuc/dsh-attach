import assert from 'node:assert/strict';
import test from 'node:test';

import {
  fetchPermissionOptions,
  isPermissionPreset,
  normalizePermissionCatalog,
  permissionPresetValues,
} from '../lib/client/permission-presets.js';

test('normalizes a 0.3 permission catalog into option rows', () => {
  const catalog = normalizePermissionCatalog({
    options: [
      { value: 'workspace-write', name: 'Workspace write', description: 'Write inside the workspace' },
      { value: 'danger-full-access', name: 'Full access' },
    ],
    defaultOptions: [{ value: 'workspace-write', name: 'Workspace write' }],
    defaultPreset: 'workspace-write',
  });
  assert.deepEqual(catalog.options, [
    { value: 'workspace-write', label: 'Workspace write', description: 'Write inside the workspace' },
    { value: 'danger-full-access', label: 'Full access', description: '' },
  ]);
  assert.equal(catalog.defaultPreset, 'workspace-write');
  assert.deepEqual(permissionPresetValues(catalog.options), ['workspace-write', 'danger-full-access']);
  assert.equal(isPermissionPreset(catalog.options, 'workspace-write'), true);
  assert.equal(isPermissionPreset(catalog.options, 'read-only'), false);
});

test('falls back to the preset key when a name is missing and drops malformed rows', () => {
  const catalog = normalizePermissionCatalog({
    options: [{ value: 'auto' }, null, { name: 'no value' }, { value: '' }],
  });
  assert.deepEqual(catalog.options, [{ value: 'auto', label: 'auto', description: '' }]);
});

test('tolerates an empty or missing catalog', () => {
  assert.deepEqual(normalizePermissionCatalog(null), { options: [], defaultOptions: [], defaultPreset: '' });
  assert.deepEqual(normalizePermissionCatalog({}), { options: [], defaultOptions: [], defaultPreset: '' });
});

test('fetches and normalizes the Host catalog, tolerating a missing route', async () => {
  const client = {
    async request(method) {
      if (method !== 'permission.catalog') throw new Error('unexpected');
      return { supported: true, catalog: { options: [{ value: 'workspace-write', name: 'Workspace' }] } };
    },
  };
  assert.deepEqual(await fetchPermissionOptions(client), [
    { value: 'workspace-write', label: 'Workspace', description: '' },
  ]);

  const missing = { async request() { throw new Error('no route'); } };
  assert.deepEqual(await fetchPermissionOptions(missing), []);
});
