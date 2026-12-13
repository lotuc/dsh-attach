/**
 * The organizer document store: transport and cache for tags and preferences.
 *
 * This module is the only place the panel talks to `/session-organizer/*`.
 * It owns four invariants the views rely on:
 *
 * 1. A failed load leaves the document non-persistable (`writable: false`);
 *    tag writes refuse, while view preferences may change locally. The view
 *    never persists a document it could not read.
 * 2. Preference writes are debounced and last-write-wins; the saved response
 *    is not adopted because it may be older than a local edit.
 * 3. Tags travel through their own endpoint. Its response is authoritative
 *    for that Session, and a refresh only replaces `tags` so it cannot clobber
 *    a preference edit in flight.
 * 4. Tag reads and writes share one queue, so a focus refresh cannot overwrite
 *    a write that finished after it started. A 200 without a state object is
 *    a failed load, not an empty document.
 *
 * The factory takes the fetch implementation so tests can drive it without a
 * Host; the module singleton is what the panel uses.
 */
import { emptyState, isLegacyState, isObject, normalizeState, setSessionTags } from '../shared/document.js';
import { PREFS_PATH, STATE_PATH, TAGS_PATH } from '../shared/routes.js';

const SAVE_DEBOUNCE_MS = 400;

/**
 * The panel's view of the organizer document. `state` is null until a load
 * succeeds; `writable` is false after a failed load until a complete read
 * recovers it.
 *
 * @typedef {object} OrganizerSnapshot
 * @property {'idle'|'loading'|'ready'} status
 * @property {object|null} state
 * @property {string|null} error
 * @property {'unreachable'|null} loadError
 * @property {boolean} writable
 */

/**
 * The Host's answer for one tag operation. `dropped` is the number of
 * additions refused by the per-Session cap.
 * @typedef {{ tags: string[], dropped: number }} TagChangeResult
 */

/**
 * @param {{ fetchImpl?: typeof fetch, debounceMs?: number }} [options]
 * @returns {{
 *   subscribe: (listener: () => void) => () => void,
 *   getSnapshot: () => OrganizerSnapshot,
 *   load: () => Promise<void>,
 *   savePrefs: (prefs: object) => void,
 *   flushPrefs: () => Promise<void>,
 *   refreshTags: () => Promise<void>,
 *   changeTags: (sessionId: string, operation: object) => Promise<TagChangeResult>,
 * }}
 */
export function createOrganizerStore({ fetchImpl = globalThis.fetch, debounceMs = SAVE_DEBOUNCE_MS } = {}) {
  let snapshot = {
    status: 'idle',
    state: null,
    error: null,
    loadError: null,
    writable: false,
  };
  const listeners = new Set();
  let prefsTimer = null;
  let prefsSaving = false;
  let prefsAgain = false;
  let prefsDirty = false;
  /** Tag reads and writes share one queue so a late refresh cannot win. */
  let tagChain = Promise.resolve();

  /** @param {Response} response @returns {Promise<never>} */
  async function fail(response) {
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (typeof body?.message === 'string' && body.message !== '') message = body.message;
    } catch {
      // keep the status-based message
    }
    throw new Error(message);
  }

  /** Read /state once; load and refreshTags share the same response shape. */
  async function readStateBody() {
    const response = await fetchImpl(STATE_PATH, { cache: 'no-store' });
    if (!response.ok) await fail(response);
    return response.json();
  }

  /** @param {() => Promise<unknown>} operation @returns {Promise<unknown>} */
  function enqueueTag(operation) {
    const run = tagChain.then(operation, operation);
    tagChain = run.then(() => {}, () => {});
    return run;
  }

  /** @param {object} patch */
  function update(patch) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  /** Persist only the view preferences; tags travel through their own endpoint. */
  async function flushPrefs() {
    if (snapshot.writable !== true) return;
    if (prefsSaving) { prefsAgain = true; return; }
    const prefs = snapshot.state?.prefs;
    if (prefs === undefined) return;
    prefsSaving = true;
    try {
      const response = await fetchImpl(PREFS_PATH, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefs }),
        cache: 'no-store',
      });
      if (!response.ok) await fail(response);
      update({ error: null });
    } catch (error) {
      update({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      prefsSaving = false;
      if (prefsAgain) { prefsAgain = false; void flushPrefs(); }
    }
  }

  /** @param {object} prefs */
  function savePrefs(prefs) {
    const current = snapshot.state;
    if (current === null) return;
    // View preferences can stay usable after a failed load; they are local
    // only because nothing may be persisted in that state.
    update({ state: { ...current, prefs: { ...prefs } } });
    if (snapshot.writable !== true) { prefsDirty = true; return; }
    prefsDirty = false;
    if (prefsTimer !== null) clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => { prefsTimer = null; void flushPrefs(); }, debounceMs);
  }

  /**
   * Load the document once. On failure it installs `emptyState()` and leaves
   * `writable: false`; a legacy document also schedules one prefs write so the
   * Host persists the normalized shape.
   */
  async function load() {
    update({ status: 'loading' });
    try {
      const body = await readStateBody();
      if (!isObject(body) || !isObject(body.state)) throw new Error('the Host returned no state');
      const raw = body.state;
      const incoming = normalizeState(raw);
      const localPrefs = prefsDirty ? snapshot.state?.prefs ?? null : null;
      const state = localPrefs === null ? incoming : { ...incoming, prefs: { ...localPrefs } };
      update({ status: 'ready', state, writable: true, loadError: null, error: null });
      if (localPrefs !== null) { prefsDirty = false; savePrefs(localPrefs); }
      else if (isLegacyState(raw) || body.migrated === true) savePrefs(incoming.prefs);
    } catch {
      prefsDirty = false;
      update({ status: 'ready', state: emptyState(), writable: false, loadError: 'unreachable', error: null });
    }
  }

  /** Refresh tags only, so caller-assigned tags appear when the window regains focus. */
  async function refreshTags() {
    return enqueueTag(async () => {
      try {
        const body = await readStateBody();
        if (!isObject(body) || !isObject(body.state)) return;
        const incoming = normalizeState(body.state);
        if (snapshot.writable !== true) {
          // The load failed earlier; a complete read now proves the document is
          // available again. Keep any view preferences edited while it was
          // read-only, then persist them now that writing is allowed.
          const localPrefs = prefsDirty ? snapshot.state?.prefs ?? null : null;
          const state = localPrefs === null ? incoming : { ...incoming, prefs: { ...localPrefs } };
          update({ state, writable: true, loadError: null, error: null, status: 'ready' });
          if (localPrefs !== null) { prefsDirty = false; savePrefs(localPrefs); }
          else if (isLegacyState(body.state) || body.migrated === true) savePrefs(incoming.prefs);
          return;
        }
        if (snapshot.state === null) return;
        update({ state: { ...snapshot.state, tags: incoming.tags } });
      } catch {
        // A failed refresh keeps the tags already on screen.
      }
    });
  }

  /**
   * Apply one tag operation and publish the Host's answer.
   * @param {string} sessionId
   * @param {{ add?: string[], remove?: string[], set?: string[] }} operation
   * @returns {Promise<TagChangeResult>}
   */
  async function changeTags(sessionId, operation) {
    return enqueueTag(async () => {
      if (snapshot.writable !== true) {
        throw new Error('the session document is read-only');
      }
      const response = await fetchImpl(TAGS_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, ...operation }),
        cache: 'no-store',
      });
      if (!response.ok) await fail(response);
      const body = await response.json();
      if (!Array.isArray(body?.tags)) throw new Error('the Host returned no tags');
      const tags = body.tags;
      const dropped = Number.isFinite(body?.dropped) ? Math.max(0, Math.trunc(body.dropped)) : 0;
      const current = snapshot.state;
      if (current !== null) {
        update({ state: { ...current, tags: setSessionTags(current.tags, sessionId, tags) } });
      }
      return { tags, dropped };
    });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot() {
      return snapshot;
    },
    load,
    savePrefs,
    flushPrefs,
    refreshTags,
    changeTags,
  };
}

/** The panel's shared store instance. */
export const store = createOrganizerStore();
