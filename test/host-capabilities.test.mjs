import assert from 'node:assert/strict';
import test from 'node:test';

import { withAttachHost } from './helpers/attach-host.mjs';

test('advertises sidechat only when the Host exposes sidechat.fork', async () => {
  await withAttachHost(async ({ client, services }) => {
    const before = await client.request('host.describe');
    assert.equal(before.host.capabilities.includes('sidechat'), false);

    services.sidechat = {
      async fork() {
        return { sessionId: 'side-1' };
      },
    };
    const after = await client.request('host.describe');
    assert.equal(after.host.capabilities.includes('sidechat'), true);
  });
});
