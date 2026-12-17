/**
 * `dsh-session-organizer` Host plugin.
 *
 * Owns one small tag document: user- or caller-assigned tags per session,
 * plus the panel's view preferences. It never writes DSH state — the Workspace
 * registry and the session log stay read-only, and a Workspace is just an
 * attribute the Client reads from DSH.
 *
 * Callers in this Host may inject `sessionOrganizerTags` and call
 * `change(sessionId, operation)`, `add(sessionId, tags)`,
 * `remove(sessionId, tags)`, `set(sessionId, tags)`, or `get(sessionId)`.
 */
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { PREFS_PATH, STATE_PATH, TAGS_PATH } from './src/shared/routes.js';
import {
  emptyState,
  isLegacyState,
  isObject,
  isValidSessionId,
  normalizePrefs,
  normalizeState,
  planTagOperation,
  setSessionTags,
} from './src/shared/document.js';

/** Stable Cordis plugin name. */
export const name = 'dsh-session-organizer';

const MAX_BODY_BYTES = 512 * 1024;

/**
 * Resolve the DSH data directory.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
function dshHome(env = process.env) {
  const configured = env.DSH_HOME?.trim();
  return configured === undefined || configured === '' ? join(homedir(), '.dsh') : configured;
}

/** @returns {string} */
function stateFile() {
  return join(dshHome(), 'session-organizer', 'state.json');
}

/** Cached normalized document keyed by path + inode/mtime/size. */
let cachedDoc = null;

/**
 * Read the document and whether it predates the tags-only shape. A file that
 * cannot be parsed, is not an object, or declares an unknown future version is
 * renamed to `state.json.bad-<timestamp>` and the caller receives an empty
 * document, so the bad file is never silently overwritten.
 * @returns {Promise<{ state: object, migrated: boolean }>}
 */
async function readDocument() {
  const file = stateFile();
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      cachedDoc = null;
      return { state: emptyState(), migrated: false };
    }
    throw error;
  }
  if (
    cachedDoc !== null
    && cachedDoc.file === file
    && cachedDoc.mtimeMs === info.mtimeMs
    && cachedDoc.size === info.size
    && cachedDoc.ino === info.ino
  ) {
    return cachedDoc.document;
  }
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      cachedDoc = null;
      return { state: emptyState(), migrated: false };
    }
    throw error;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    // Keep the unreadable file instead of silently overwriting it on the next
    // write; the caller starts from an empty document.
    cachedDoc = null;
    await rename(file, `${file}.bad-${Date.now()}`);
    return { state: emptyState(), migrated: false };
  }
  if (!isObject(raw) || (raw.version !== undefined && raw.version !== 1 && raw.version !== 2)) {
    // A JSON value of the wrong shape or a future version must not be
    // normalized away and then overwritten by the next write.
    cachedDoc = null;
    await rename(file, `${file}.bad-${Date.now()}`);
    return { state: emptyState(), migrated: false };
  }
  const migrated = isLegacyState(raw);
  const document = { state: normalizeState(raw), migrated };
  cachedDoc = {
    file,
    mtimeMs: info.mtimeMs,
    size: info.size,
    ino: info.ino,
    document,
  };
  return document;
}

/**
 * @returns {Promise<object>}
 */
async function readState() {
  return (await readDocument()).state;
}

/**
 * @param {object} state
 * @returns {Promise<void>}
 */
async function writeState(state) {
  const file = stateFile();
  const text = `${JSON.stringify(state, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw Object.assign(new Error('organizer state is too large'), { statusCode: 413 });
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, file);
  try {
    const info = await stat(file);
    cachedDoc = {
      file,
      mtimeMs: info.mtimeMs,
      size: info.size,
      ino: info.ino,
      document: { state, migrated: false },
    };
  } catch {
    cachedDoc = null;
  }
}

/** Serialize read-modify-write operations so two callers cannot drop a tag. */
let writeChain = Promise.resolve();
function enqueue(operation) {
  const run = writeChain.then(operation, operation);
  writeChain = run.then(() => {}, () => {});
  return run;
}

/**
 * Apply one tag operation to the document.
 * Resolves to the Session's new tags and the number of additions the 12-tag
 * cap refused. A bad sessionId is a 400; a too-large document is a 413; all
 * operations are serialized by the process-wide enqueue.
 * @param {{ sessionId: string, add?: unknown[], remove?: unknown[], set?: unknown[] }} request
 * @returns {Promise<{ tags: string[], dropped: number }>}
 */
function applyTags(request) {
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
  if (!isValidSessionId(sessionId)) {
    throw Object.assign(new Error('sessionId is required'), { statusCode: 400 });
  }
  for (const field of ['add', 'remove', 'set']) {
    if (request[field] !== undefined && !Array.isArray(request[field])) {
      throw Object.assign(new Error(`${field} must be an array of tag names`), { statusCode: 400 });
    }
  }
  return enqueue(async () => {
    const state = await readState();
    const existing = state.tags[sessionId] ?? [];
    const { tags: next, dropped } = planTagOperation(existing, request);
    const tags = setSessionTags(state.tags, sessionId, next);
    await writeState({ ...state, tags, updatedAt: Date.now() });
    return { tags: next, dropped };
  });
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<unknown>}
 */
async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error('request body is too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  if (size === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { statusCode: 400 });
  }
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  response.end(text);
}

/**
 * Mount the organizer routes and expose the tag service.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: STATE_PATH,
      auth: 'required',
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          sendJson(response, 405, { code: 'method-not-allowed', message: 'GET is required' });
          return;
        }
        try {
          const document = await readDocument();
          sendJson(response, 200, { state: document.state, migrated: document.migrated });
        } catch (error) {
          sendJson(response, 500, { code: 'state-failed', message: String(error) });
        }
      },
    }), 'dsh-session-organizer: state route');

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: PREFS_PATH,
      auth: 'required',
      handler: async (request, response) => {
        if (request.method !== 'PUT') {
          sendJson(response, 405, { code: 'method-not-allowed', message: 'PUT is required' });
          return;
        }
        try {
          const body = await readJsonBody(request);
          if (!isObject(body) || !isObject(body.prefs)) {
            sendJson(response, 400, { code: 'bad-prefs', message: 'prefs are required' });
            return;
          }
          const state = await enqueue(async () => {
            const current = await readState();
            const next = {
              ...current,
              prefs: normalizePrefs({ ...current.prefs, ...body.prefs }),
              updatedAt: Date.now(),
            };
            await writeState(next);
            return next;
          });
          sendJson(response, 200, { state });
        } catch (error) {
          const status = typeof error?.statusCode === 'number' ? error.statusCode : 500;
          sendJson(response, status, { code: 'prefs-failed', message: error instanceof Error ? error.message : String(error) });
        }
      },
    }), 'dsh-session-organizer: prefs route');

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: TAGS_PATH,
      auth: 'required',
      handler: async (request, response) => {
        if (request.method !== 'POST') {
          sendJson(response, 405, { code: 'method-not-allowed', message: 'POST is required' });
          return;
        }
        try {
          const body = await readJsonBody(request);
          if (!isObject(body)) {
            sendJson(response, 400, { code: 'bad-tags', message: 'a tag request object is required' });
            return;
          }
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : body.sessionId;
          const result = await applyTags({ ...body, sessionId });
          sendJson(response, 200, { sessionId, tags: result.tags, dropped: result.dropped });
        } catch (error) {
          const status = typeof error?.statusCode === 'number' ? error.statusCode : 500;
          sendJson(response, status, { code: 'tags-failed', message: error instanceof Error ? error.message : String(error) });
        }
      },
    }), 'dsh-session-organizer: tags route');
  });

  const service = {
    /** @param {string} sessionId @returns {Promise<string[]>} */
    async get(sessionId) {
      const state = await readState();
      return state.tags[sessionId] ?? [];
    },
    /**
     * Apply a combined operation; `set` (even empty) takes precedence, and
     * remove+add are applied together like the HTTP route.
     * @param {string} sessionId
     * @param {{ add?: string[], remove?: string[], set?: string[] }} operation
     * @returns {Promise<{ tags: string[], dropped: number }>}
     */
    change(sessionId, operation) {
      return applyTags({ ...operation, sessionId });
    },
    /** @param {string} sessionId @param {string[]} tags @returns {Promise<{ tags: string[], dropped: number }>} */
    add(sessionId, tags) {
      return applyTags({ sessionId, add: tags });
    },
    /** @param {string} sessionId @param {string[]} tags @returns {Promise<{ tags: string[], dropped: number }>} */
    remove(sessionId, tags) {
      return applyTags({ sessionId, remove: tags });
    },
    /** @param {string} sessionId @param {string[]} tags @returns {Promise<{ tags: string[], dropped: number }>} */
    set(sessionId, tags) {
      return applyTags({ sessionId, set: tags });
    },
  };
  ctx.effect(() => {
    const dispose = ctx.reflect?.provide?.('sessionOrganizerTags', service);
    return typeof dispose === 'function' ? dispose : () => {};
  }, 'dsh-session-organizer: tag service');
}
