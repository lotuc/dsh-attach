/**
 * Focus bridge between the TUI and the DSH Web/Desktop client plugin.
 *
 * The TUI writes one request file; the browser half polls the authenticated
 * `/dsh-attach/focus` webServer route, consumes it and calls
 * `ctx.uiWorkspace.openSession(sessionId)`. `dsh://open` is only used to raise
 * the window; no session id travels through the protocol.
 *
 * The endpoint is registered on DSH's own web server with the default
 * `auth: "required"` policy, so it never opens a second listener or accepts
 * unauthenticated reads.
 */
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveDshHome } from '../shared/paths.js';

export const FOCUS_PATH = '/dsh-attach/focus';
export const FOCUS_TTL_MS = 30_000;

export function focusRequestPath(home = resolveDshHome()) {
  return join(home, 'dsh-attach', 'focus-request.json');
}

/** Write a one-shot focus request for the browser half. */
export function writeFocusRequest(sessionId, { home = resolveDshHome(), now = Date.now() } = {}) {
  const id = String(sessionId ?? '').trim();
  if (id === '') throw new Error('sessionId is required');
  const path = focusRequestPath(home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ sessionId: id, at: now }), { mode: 0o600 });
  return path;
}

/** Read and consume one unexpired request, or null. */
export function takeFocusRequest({ home = resolveDshHome(), now = Date.now() } = {}) {
  const path = focusRequestPath(home);
  let value;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  try {
    unlinkSync(path);
  } catch {
    // Another consumer already took it.
  }
  if (value === null || typeof value !== 'object') return null;
  if (typeof value.sessionId !== 'string' || value.sessionId === '') return null;
  if (!Number.isFinite(value.at) || now - value.at > FOCUS_TTL_MS || value.at > now + 5_000) return null;
  return value.sessionId;
}

/**
 * Serve one focus poll. Admission is owned by the webServer route (default
 * `auth: "required"`); this handler only reads and consumes the request file.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {{home?: string}} [options]
 */
export function serveFocus(request, response, { home = resolveDshHome() } = {}) {
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET', 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  const sessionId = takeFocusRequest({ home });
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(sessionId === null ? {} : { sessionId }));
}
