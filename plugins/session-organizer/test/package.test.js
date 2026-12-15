import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('the package ships the source halves its entrypoints use', () => {
  assert.ok(Array.isArray(pkg.files));
  assert.ok(pkg.files.includes('src'), 'files must include src: index.js imports src/shared and the Client builds from src/client');
  assert.ok(pkg.files.includes('index.js'), 'files must include the Host entrypoint');
  assert.ok(pkg.files.includes('client.js'), 'files must include the built Client bundle');
  for (const entry of pkg.files) {
    if (entry.includes('*')) continue;
    assert.ok(existsSync(join(root, entry)), `files entry ${entry} must exist`);
  }
  for (const directory of ['src/shared', 'src/client']) {
    assert.ok(existsSync(join(root, directory)), `${directory} must exist`);
  }
  assert.equal(existsSync(join(root, 'src/host')), false, 'the Host half lives in index.js, not src/host');
  assert.equal(pkg.main, './index.js');
  for (const target of Object.values(pkg.exports)) {
    if (typeof target !== 'string' || target.includes('*')) continue;
    assert.ok(existsSync(join(root, target)), `exports target ${target} must exist`);
  }
  assert.ok(existsSync(join(root, pkg.dsh.bundle.patch)), 'the bundle patch must exist');
});
