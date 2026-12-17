import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  FOCUS_PATH,
  FOCUS_TTL_MS,
  serveFocus,
  takeFocusRequest,
  writeFocusRequest,
} from '../lib/host/focus-bridge.js';

test('writes and consumes one unexpired focus request', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-focus-'));
  try {
    assert.equal(takeFocusRequest({ home }), null);
    writeFocusRequest('s1', { home, now: 1000 });
    assert.equal(takeFocusRequest({ home, now: 1001 }), 's1');
    assert.equal(takeFocusRequest({ home, now: 1001 }), null);
    writeFocusRequest('s2', { home, now: 1000 });
    assert.equal(takeFocusRequest({ home, now: 1000 + FOCUS_TTL_MS + 1 }), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function mockResponse() {
  const out = { statusCode: null, headers: {}, body: '' };
  return {
    out,
    writeHead(statusCode, headers = {}) {
      out.statusCode = statusCode;
      out.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    },
    end(body = '') {
      out.body = String(body);
    },
  };
}

test('serves the pending request without a CORS wildcard or extra listener', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-focus-http-'));
  try {
    assert.equal(FOCUS_PATH, '/dsh-attach/focus');
    writeFocusRequest('s3', { home });

    const first = mockResponse();
    serveFocus({ method: 'GET' }, first, { home });
    assert.equal(first.out.statusCode, 200);
    assert.equal(first.out.headers['content-type'], 'application/json');
    assert.equal(first.out.headers['cache-control'], 'no-store');
    assert.equal(first.out.headers['access-control-allow-origin'], undefined);
    assert.deepEqual(JSON.parse(first.out.body), { sessionId: 's3' });

    const consumed = mockResponse();
    serveFocus({ method: 'GET' }, consumed, { home });
    assert.deepEqual(JSON.parse(consumed.out.body), {});

    const method = mockResponse();
    serveFocus({ method: 'POST' }, method, { home });
    assert.equal(method.out.statusCode, 405);
    assert.equal(method.out.headers.allow, 'GET');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
