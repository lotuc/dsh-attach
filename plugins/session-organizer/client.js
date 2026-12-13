window.__ModuleLoader__.load({
  id: "dsh-session-organizer",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.jsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);
var import_react = require("react");

// src/shared/document.js
function tagKey(value) {
  return String(value ?? "").toLowerCase();
}
var MAX_SESSION_ID_LENGTH = 200;
function isValidSessionId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SESSION_ID_LENGTH;
}
var MAX_TAG_LENGTH = 32;
var MAX_TAGS_PER_SESSION = 12;
var TIMELINE_GROUP = "day";
var TAG_GROUP = "tag";
var WORKSPACE_GROUP = "workspace";
var FLAT_GROUP = "none";
var GROUP_OPTIONS = Object.freeze([
  Object.freeze({ value: TIMELINE_GROUP, labelKey: "panel.group.day" }),
  Object.freeze({ value: TAG_GROUP, labelKey: "panel.group.tag" }),
  Object.freeze({ value: WORKSPACE_GROUP, labelKey: "panel.group.workspace" }),
  Object.freeze({ value: FLAT_GROUP, labelKey: "panel.group.none" })
]);
var GROUP_BY = GROUP_OPTIONS.map((option) => option.value);
var VIEW_OPTIONS = Object.freeze([
  Object.freeze({ kind: "board", labelKey: "panel.view.board" }),
  ...GROUP_OPTIONS.map((option) => Object.freeze({
    kind: "list",
    groupBy: option.value,
    labelKey: option.labelKey
  }))
]);
function viewOf(prefs) {
  return isObject(prefs) && prefs.view === "list" ? "list" : "board";
}
var DAY_BUCKET_TABLE = Object.freeze([
  Object.freeze({ key: "today", startOffsetMs: 0 }),
  Object.freeze({ key: "yesterday", startOffsetMs: -864e5 }),
  Object.freeze({ key: "week", startOffsetMs: -7 * 864e5 }),
  Object.freeze({ key: "earlier", startOffsetMs: -Infinity })
]);
var DAY_BUCKETS = Object.freeze(DAY_BUCKET_TABLE.map((bucket) => bucket.key));
var TODAY_BUCKET = DAY_BUCKETS[0];
function daySectionKey(bucket) {
  return `day:${bucket}`;
}
var DEFAULT_COLLAPSED = Object.freeze([daySectionKey(DAY_BUCKETS[DAY_BUCKETS.length - 1])]);
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function normalizeTag(value) {
  return String(value ?? "").trim().replace(/^#+/, "").replace(/\s+/g, "-").slice(0, MAX_TAG_LENGTH);
}
function planTagOperation(existing, operation = {}) {
  const setMode = Array.isArray(operation.set);
  const removed = new Set((Array.isArray(operation.remove) ? operation.remove : []).map((tag) => tagKey(normalizeTag(tag))).filter((key) => key !== ""));
  const next = setMode ? [] : (Array.isArray(existing) ? existing : []).filter((tag) => !removed.has(tagKey(tag)));
  let dropped = 0;
  const droppedKeys = /* @__PURE__ */ new Set();
  for (const raw of setMode ? operation.set : Array.isArray(operation.add) ? operation.add : []) {
    const tag = normalizeTag(raw);
    if (tag === "") continue;
    const key = tagKey(tag);
    if (next.some((existingTag) => tagKey(existingTag) === key)) continue;
    if (next.length >= MAX_TAGS_PER_SESSION) {
      if (!droppedKeys.has(key)) {
        droppedKeys.add(key);
        dropped += 1;
      }
      continue;
    }
    next.push(tag);
  }
  return { tags: next, dropped };
}
function mergeTags(existing, add, remove) {
  return planTagOperation(existing, { add, remove }).tags;
}
function setSessionTags(tags, sessionId, list) {
  const next = isObject(tags) ? { ...tags } : {};
  if (!Array.isArray(list) || list.length === 0) delete next[sessionId];
  else next[sessionId] = [...list];
  return next;
}
function normalizePrefs(value, resetCollapsed = false) {
  const prefs = isObject(value) ? value : {};
  const groupBy = typeof prefs.groupBy === "string" && GROUP_BY.includes(prefs.groupBy) ? prefs.groupBy : TIMELINE_GROUP;
  const collapsed = resetCollapsed ? [...DEFAULT_COLLAPSED] : Array.isArray(prefs.collapsed) ? prefs.collapsed.filter((key) => typeof key === "string" && key !== "").slice(0, 100) : [...DEFAULT_COLLAPSED];
  const view = viewOf(prefs);
  return { archived: prefs.archived === true, groupBy, collapsed, view };
}
function isLegacyState(value) {
  return isObject(value) && (value.version !== 2 || Array.isArray(value.groups));
}
function normalizeState(value) {
  const raw = isObject(value) ? value : {};
  const tags = {};
  if (isObject(raw.tags)) {
    for (const [sessionId, list] of Object.entries(raw.tags)) {
      if (!isValidSessionId(sessionId) || !Array.isArray(list)) continue;
      const normalized = mergeTags([], list, []);
      if (normalized.length > 0) tags[sessionId] = normalized;
    }
  }
  return {
    version: 2,
    tags,
    prefs: normalizePrefs(raw.prefs, isLegacyState(raw)),
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : 0
  };
}
function emptyState() {
  return { version: 2, tags: {}, prefs: normalizePrefs(void 0), updatedAt: 0 };
}

// src/client/session-actions.js
function isActiveWorkRefusal(error) {
  return error !== null && typeof error === "object" && error.name === "WorkspaceArchiveError" && error.rpcError?.code === "workspace/session-active";
}
function activityDetail(error) {
  const activity = error?.rpcError?.details?.activity;
  if (!Array.isArray(activity)) return "";
  return activity.map((entry) => entry !== null && typeof entry === "object" && typeof entry.kind === "string" ? entry.kind : "").filter(Boolean).join(", ");
}
async function archiveSessionWithConfirmation(id, { archiveSession, confirm, t }) {
  try {
    await archiveSession(id);
    return { archived: true };
  } catch (error) {
    if (!isActiveWorkRefusal(error)) return { archived: false, error };
    const detail = activityDetail(error);
    const message = t("panel.archiveRunning", {
      detail: detail === "" ? t("panel.runningWork") : detail
    });
    if (typeof confirm !== "function" || confirm(message) !== true) {
      return { archived: false, cancelled: true };
    }
    try {
      await archiveSession(id, { stopActivity: true });
      return { archived: true };
    } catch (next) {
      return { archived: false, error: next };
    }
  }
}

// src/shared/routes.js
var STATE_PATH = "/session-organizer/state";
var PREFS_PATH = "/session-organizer/prefs";
var TAGS_PATH = "/session-organizer/tags";

// src/client/store.js
var SAVE_DEBOUNCE_MS = 400;
function createOrganizerStore({ fetchImpl = globalThis.fetch, debounceMs = SAVE_DEBOUNCE_MS } = {}) {
  let snapshot = {
    status: "idle",
    state: null,
    error: null,
    loadError: null,
    writable: false
  };
  const listeners = /* @__PURE__ */ new Set();
  let prefsTimer = null;
  let prefsSaving = false;
  let prefsAgain = false;
  let prefsDirty = false;
  let tagChain = Promise.resolve();
  async function fail(response) {
    let message = `HTTP ${response.status}`;
    try {
      const body = await response.json();
      if (typeof body?.message === "string" && body.message !== "") message = body.message;
    } catch {
    }
    throw new Error(message);
  }
  async function readStateBody() {
    const response = await fetchImpl(STATE_PATH, { cache: "no-store" });
    if (!response.ok) await fail(response);
    return response.json();
  }
  function enqueueTag(operation) {
    const run = tagChain.then(operation, operation);
    tagChain = run.then(() => {
    }, () => {
    });
    return run;
  }
  function update(patch) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }
  async function flushPrefs() {
    if (snapshot.writable !== true) return;
    if (prefsSaving) {
      prefsAgain = true;
      return;
    }
    const prefs = snapshot.state?.prefs;
    if (prefs === void 0) return;
    prefsSaving = true;
    try {
      const response = await fetchImpl(PREFS_PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefs }),
        cache: "no-store"
      });
      if (!response.ok) await fail(response);
      update({ error: null });
    } catch (error) {
      update({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      prefsSaving = false;
      if (prefsAgain) {
        prefsAgain = false;
        void flushPrefs();
      }
    }
  }
  function savePrefs(prefs) {
    const current = snapshot.state;
    if (current === null) return;
    update({ state: { ...current, prefs: { ...prefs } } });
    if (snapshot.writable !== true) {
      prefsDirty = true;
      return;
    }
    prefsDirty = false;
    if (prefsTimer !== null) clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => {
      prefsTimer = null;
      void flushPrefs();
    }, debounceMs);
  }
  async function load() {
    update({ status: "loading" });
    try {
      const body = await readStateBody();
      if (!isObject(body) || !isObject(body.state)) throw new Error("the Host returned no state");
      const raw = body.state;
      const incoming = normalizeState(raw);
      const localPrefs = prefsDirty ? snapshot.state?.prefs ?? null : null;
      const state = localPrefs === null ? incoming : { ...incoming, prefs: { ...localPrefs } };
      update({ status: "ready", state, writable: true, loadError: null, error: null });
      if (localPrefs !== null) {
        prefsDirty = false;
        savePrefs(localPrefs);
      } else if (isLegacyState(raw) || body.migrated === true) savePrefs(incoming.prefs);
    } catch {
      prefsDirty = false;
      update({ status: "ready", state: emptyState(), writable: false, loadError: "unreachable", error: null });
    }
  }
  async function refreshTags() {
    return enqueueTag(async () => {
      try {
        const body = await readStateBody();
        if (!isObject(body) || !isObject(body.state)) return;
        const incoming = normalizeState(body.state);
        if (snapshot.writable !== true) {
          const localPrefs = prefsDirty ? snapshot.state?.prefs ?? null : null;
          const state = localPrefs === null ? incoming : { ...incoming, prefs: { ...localPrefs } };
          update({ state, writable: true, loadError: null, error: null, status: "ready" });
          if (localPrefs !== null) {
            prefsDirty = false;
            savePrefs(localPrefs);
          } else if (isLegacyState(body.state) || body.migrated === true) savePrefs(incoming.prefs);
          return;
        }
        if (snapshot.state === null) return;
        update({ state: { ...snapshot.state, tags: incoming.tags } });
      } catch {
      }
    });
  }
  async function changeTags(sessionId, operation) {
    return enqueueTag(async () => {
      if (snapshot.writable !== true) {
        throw new Error("the session document is read-only");
      }
      const response = await fetchImpl(TAGS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, ...operation }),
        cache: "no-store"
      });
      if (!response.ok) await fail(response);
      const body = await response.json();
      if (!Array.isArray(body?.tags)) throw new Error("the Host returned no tags");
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
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    load,
    savePrefs,
    flushPrefs,
    refreshTags,
    changeTags
  };
}
var store = createOrganizerStore();

// src/shared/session.js
function isSubagentSession(session) {
  return session !== null && typeof session === "object" && session.origin === "subagent";
}

// src/client/derive.js
var UNTAGGED_SECTION = "synthetic:untagged";
var NO_WORKSPACE_SECTION = "synthetic:no-workspace";
function tagSectionKey(tag) {
  return `tag:${tagKey(tag)}`;
}
function workspaceSectionKey(id) {
  return `workspace:${id}`;
}
function text(value) {
  return typeof value === "string" ? value : "";
}
function normalizeSlashes(path) {
  return path.replace(/\\/g, "/");
}
function basename(path) {
  const parts = normalizeSlashes(path).split("/").filter((part) => part !== "");
  return parts.length === 0 ? path : parts[parts.length - 1];
}
function workspaceLabel(workspace) {
  return String(workspace?.title || basename(workspace?.path ?? ""));
}
function displayPath(path) {
  return normalizeSlashes(path).replace(/^\/(?:Users|home)\/[^/]+/, "~");
}
function sessionHint(row) {
  return row.workspace ? workspaceLabel(row.workspace) : displayPath(row.cwd);
}
function runKind(row) {
  if (row.status?.running === true || row.session.running === true) return "own";
  if ((row.agents?.running ?? 0) > 0) return "agents";
  return null;
}
function rowRunning(row) {
  return runKind(row) !== null;
}
function rowState(row) {
  if (row.status?.pendingInteraction != null) return "needs";
  if (rowRunning(row)) return "running";
  if (row.status?.completionUnread === true) return "unread";
  return "idle";
}
function isVisibleSession(sessionId, archived, showArchived) {
  return showArchived || !archived.has(sessionId);
}
function dayBucket(timestamp, now) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const age = timestamp - start.getTime();
  for (const bucket of DAY_BUCKET_TABLE) {
    if (age >= bucket.startOffsetMs) return bucket.key;
  }
  return DAY_BUCKET_TABLE[DAY_BUCKET_TABLE.length - 1].key;
}
function selectSessions(list) {
  const ids = Array.isArray(list?.ids) ? list.ids : [];
  const byId = list?.byId ?? {};
  const output = [];
  for (const id of ids) {
    const summary = byId[id];
    if (summary === void 0 || summary.blank === true) continue;
    if (isSubagentSession(summary)) continue;
    output.push(summary);
  }
  return output;
}
function tagActivityItems(tags) {
  const items = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of Array.isArray(tags) ? tags : []) {
    const tag = normalizeTag(raw);
    if (tag === "") continue;
    const key = tagKey(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ id: tag, status: "inactive", text: `#${tag}`, time: null });
  }
  return items;
}
function countTaggedRoots(list, tags) {
  const bySession = tags ?? {};
  let count = 0;
  for (const summary of selectSessions(list)) {
    const rowTags = bySession[summary.id];
    if (!Array.isArray(rowTags)) continue;
    if (rowTags.some((tag) => normalizeTag(tag) !== "")) count += 1;
  }
  return count;
}
function buildAgentCounts(list) {
  const ids = Array.isArray(list?.ids) ? list.ids : [];
  const byId = list?.byId ?? {};
  const summaries = /* @__PURE__ */ new Map();
  const rows = [];
  for (const id of ids) {
    const summary = byId[id];
    if (summary === null || typeof summary !== "object") continue;
    summaries.set(id, summary);
    rows.push(summary);
  }
  const rootOf = (sessionId) => {
    let current = summaries.get(sessionId);
    const seen = /* @__PURE__ */ new Set();
    while (current !== void 0 && isSubagentSession(current)) {
      const currentId = typeof current.id === "string" ? current.id : "";
      if (currentId === "" || seen.has(currentId)) return null;
      seen.add(currentId);
      const parentId = typeof current.parentId === "string" && current.parentId !== "" ? current.parentId : null;
      current = parentId === null ? void 0 : summaries.get(parentId);
    }
    return typeof current?.id === "string" ? current.id : null;
  };
  const counts = {};
  for (const summary of rows) {
    if (!isSubagentSession(summary)) continue;
    const id = typeof summary.id === "string" ? summary.id : "";
    if (id === "") continue;
    const root = rootOf(id);
    if (root === null) continue;
    const entry = counts[root] ?? { total: 0, running: 0 };
    entry.total += 1;
    if (summary.running === true) entry.running += 1;
    counts[root] = entry;
  }
  return counts;
}
function buildRows({
  sessions,
  archived,
  pinned,
  workspaceBySession,
  tags,
  showArchived,
  query,
  filterTag,
  statuses,
  agents,
  now
}) {
  const needle = query.trim().toLowerCase();
  const wanted = filterTag === null ? null : tagKey(filterTag);
  const output = [];
  let archivedHidden = 0;
  for (const summary of sessions) {
    const id = summary.id;
    if (!isVisibleSession(id, archived, showArchived)) {
      archivedHidden += 1;
      continue;
    }
    const isArchived = archived.has(id);
    const workspace = workspaceBySession.get(id) ?? null;
    const rowTags = tags[id] ?? [];
    const title = text(summary.title).trim() || text(summary.displayTitle) || id;
    const cwd = text(summary.cwd);
    if (needle !== "") {
      const haystack = `${title} ${cwd} ${workspace === null ? "" : `${workspace.title ?? ""} ${workspace.path ?? ""}`} ${rowTags.join(" ")}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    if (wanted !== null && !rowTags.some((tag) => tagKey(tag) === wanted)) continue;
    output.push({
      id,
      session: summary,
      title,
      cwd,
      workspace,
      tags: rowTags,
      archived: isArchived,
      pinned: pinned.has(id),
      status: statuses.get(id),
      agents: agents[id] ?? null,
      now
    });
  }
  output.sort((left, right) => (Number(right.session.updatedAt) || 0) - (Number(left.session.updatedAt) || 0));
  return { rows: output, archivedHidden };
}
function buildTagCounts({ sessions, tags, archived, showArchived, filterTag }) {
  const wanted = filterTag === null ? null : tagKey(filterTag);
  const map = /* @__PURE__ */ new Map();
  for (const summary of sessions) {
    if (!isVisibleSession(summary.id, archived, showArchived)) continue;
    for (const tag of tags[summary.id] ?? []) {
      const key = tagKey(tag);
      const entry = map.get(key) ?? { label: tag, count: 0 };
      entry.count += 1;
      map.set(key, entry);
    }
  }
  if (wanted !== null && !map.has(wanted)) map.set(wanted, { label: filterTag, count: 0 });
  return [...map.entries()].sort((left, right) => right[1].count - left[1].count || left[1].label.localeCompare(right[1].label));
}
function buildAttention(rows) {
  const needs = [];
  const active = [];
  const pinned = [];
  const shown = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const state = rowState(row);
    if (state === "needs") {
      needs.push(row);
      shown.add(row.id);
    } else if (state === "running") {
      active.push(row);
      shown.add(row.id);
    }
  }
  for (const row of rows) {
    if (row.pinned && !shown.has(row.id)) pinned.push(row);
  }
  return { needs, active, pinned };
}
function buildStream({ rows, focus, groupBy, now, t, workspaceItems }) {
  const attention = /* @__PURE__ */ new Set();
  for (const row of [...focus.needs, ...focus.active, ...focus.pinned]) attention.add(row.id);
  const source = attention.size === 0 ? rows : rows.filter((row) => !attention.has(row.id));
  const sections = [];
  const summarize = (sectionRows) => {
    let pending = 0;
    let running = 0;
    for (const row of sectionRows) {
      const state = rowState(row);
      if (state === "needs") pending += 1;
      else if (state === "running") running += 1;
    }
    return { pending, running };
  };
  const push = (key, title, path, sectionRows, virtual = false) => {
    sections.push({ key, title, path, count: sectionRows.length, rows: sectionRows, virtual, ...summarize(sectionRows) });
  };
  if (groupBy === TIMELINE_GROUP) {
    const buckets = Object.fromEntries(DAY_BUCKETS.map((bucket) => [bucket, []]));
    for (const row of source) buckets[dayBucket(Number(row.session.updatedAt) || 0, now)].push(row);
    for (const bucket of DAY_BUCKETS) {
      if (buckets[bucket].length === 0) continue;
      push(daySectionKey(bucket), t(`panel.day.${bucket}`), "", buckets[bucket]);
    }
    return sections;
  }
  if (groupBy === TAG_GROUP) {
    const groups = /* @__PURE__ */ new Map();
    const untagged = [];
    for (const row of source) {
      if (row.tags.length === 0) {
        untagged.push(row);
        continue;
      }
      for (const tag of row.tags) {
        const key = tagKey(tag);
        const entry = groups.get(key) ?? { label: tag, rows: [] };
        entry.rows.push(row);
        groups.set(key, entry);
      }
    }
    const ordered = [...groups.entries()].sort((left, right) => right[1].rows.length - left[1].rows.length || left[1].label.localeCompare(right[1].label));
    for (const [key, entry] of ordered) push(tagSectionKey(key), `#${entry.label}`, "", entry.rows);
    if (untagged.length > 0) push(UNTAGGED_SECTION, t("panel.untagged"), "", untagged);
    return sections;
  }
  if (groupBy === WORKSPACE_GROUP) {
    const byWorkspace = /* @__PURE__ */ new Map();
    const loose = [];
    for (const row of source) {
      const workspace = row.workspace;
      if (workspace === null || workspace === void 0) {
        loose.push(row);
        continue;
      }
      const id = workspace.workspaceId;
      const entry = byWorkspace.get(id) ?? { workspace, rows: [] };
      entry.rows.push(row);
      byWorkspace.set(id, entry);
    }
    const ordered = [...byWorkspace.values()].sort((left, right) => {
      const leftIndex = (workspaceItems ?? []).findIndex((item) => item.workspaceId === left.workspace.workspaceId);
      const rightIndex = (workspaceItems ?? []).findIndex((item) => item.workspaceId === right.workspace.workspaceId);
      return leftIndex - rightIndex;
    });
    for (const entry of ordered) {
      const id = entry.workspace.workspaceId;
      push(workspaceSectionKey(id), workspaceLabel(entry.workspace), String(entry.workspace.path ?? ""), entry.rows);
    }
    if (loose.length > 0) push(NO_WORKSPACE_SECTION, t("panel.noWorkspace"), "", loose);
    return sections;
  }
  if (source.length > 0) push("all", t("panel.allSessions"), "", source);
  return sections;
}
function buildBoard({ rows, now, t }) {
  const needs = [];
  const active = [];
  const today = [];
  const earlier = [];
  for (const row of rows) {
    const state = rowState(row);
    if (state === "needs") needs.push(row);
    else if (state === "running") active.push(row);
    else if (dayBucket(Number(row.session.updatedAt) || 0, now) === TODAY_BUCKET) today.push(row);
    else earlier.push(row);
  }
  return [
    { key: "needs", title: t("panel.needs"), tone: "warn", rows: needs },
    { key: "active", title: t("panel.active"), tone: "ok", rows: active },
    { key: "today", title: t("panel.day.today"), tone: "idle", rows: today },
    {
      key: "earlier",
      title: t("panel.day.earlier"),
      tone: void 0,
      rows: earlier,
      summary: true,
      pinned: earlier.filter((row) => row.pinned),
      rest: earlier.length - earlier.filter((row) => row.pinned).length
    }
  ];
}

// src/client/index.jsx
var import_jsx_runtime = require("react/jsx-runtime");
var PANEL_ID = "session-organizer";
var NS = "session-organizer";
var en = {
  "panel.label": "All sessions",
  "shortcut.open": "Toggle all sessions",
  "panel.title": "Sessions",
  "panel.searchPlaceholder": "Filter by title, tag, workspace or folder\u2026",
  "panel.showArchived": "Show archived",
  "panel.view": "View",
  "panel.view.board": "Board",
  "panel.group.day": "Timeline",
  "panel.group.tag": "Tags",
  "panel.group.workspace": "Workspace",
  "panel.group.none": "Flat",
  "panel.day.today": "Today",
  "panel.day.yesterday": "Yesterday",
  "panel.day.week": "Last 7 days",
  "panel.day.earlier": "Earlier",
  "panel.untagged": "Untagged",
  "panel.noWorkspace": "No workspace",
  "panel.allSessions": "All sessions",
  "panel.openTimeline": "Open timeline",
  "panel.nothing": "Nothing here",
  "panel.earlierSummary": "{count} earlier sessions",
  "panel.tags": "Tags",
  "panel.filters": "Filters",
  "panel.open": "Open",
  "panel.noTags": "No tags yet",
  "panel.tipTagsShort": "No tags yet \u2014 click the tag icon on a session to add one.",
  "panel.tipTagsReadOnly": "No tags yet \u2014 tag editing is disabled while the organizer document is unavailable.",
  "panel.clearFilters": "Clear",
  "panel.noTagMatch": "No sessions tagged #{tag}",
  "panel.addTag": "Add",
  "panel.tagPlaceholder": "Add tag\u2026",
  "panel.done": "Done",
  "panel.removeTag": "Remove tag {tag}",
  "panel.tag": "Tag",
  "panel.readOnly": "Read-only",
  "panel.needs": "Needs you",
  "panel.active": "Active",
  "panel.pinned": "Pinned",
  "panel.results": "Results",
  "panel.empty": "No sessions yet.",
  "panel.noMatch": "No session matches this filter.",
  "panel.loading": "Loading\u2026",
  "panel.retry": "Retry",
  "panel.loadFailed": "The organizer document could not be loaded; tag editing is disabled and view changes will not be saved.",
  "panel.saveFailed": "View preferences could not be saved: {message}",
  "panel.actionFailed": "Action failed: {message}",
  "panel.pin": "Pin",
  "panel.unpin": "Unpin",
  "panel.archive": "Archive",
  "panel.unarchive": "Unarchive",
  "panel.archived": "Archived",
  "panel.unread": "Unread",
  "panel.agentsRunning": "Subagents running",
  "panel.tagLimit": "Tag limit reached; {count} tag(s) were not added.",
  "panel.agentsTitle": "{running} of {total} subagents running",
  "panel.archiveRunning": "This session still has running work ({detail}). Stop it and archive?",
  "panel.runningWork": "running work",
  "panel.count": "{count}",
  "panel.hiddenArchived": "{count} archived hidden",
  "panel.taggedCount": "{count} tagged sessions"
};
var zh = {
  "panel.label": "\u5168\u90E8\u4F1A\u8BDD",
  "shortcut.open": "\u5207\u6362\u5168\u90E8\u4F1A\u8BDD",
  "panel.title": "\u4F1A\u8BDD",
  "panel.searchPlaceholder": "\u6309\u6807\u9898\u3001\u6807\u7B7E\u3001\u5DE5\u4F5C\u533A\u6216\u76EE\u5F55\u8FC7\u6EE4\u2026",
  "panel.showArchived": "\u663E\u793A\u5DF2\u5F52\u6863",
  "panel.view": "\u89C6\u56FE",
  "panel.view.board": "\u770B\u677F",
  "panel.group.day": "\u65F6\u95F4\u7EBF",
  "panel.group.tag": "\u6807\u7B7E",
  "panel.group.workspace": "\u5DE5\u4F5C\u533A",
  "panel.group.none": "\u5168\u90E8",
  "panel.day.today": "\u4ECA\u5929",
  "panel.day.yesterday": "\u6628\u5929",
  "panel.day.week": "\u6700\u8FD1 7 \u5929",
  "panel.day.earlier": "\u66F4\u65E9",
  "panel.untagged": "\u65E0\u6807\u7B7E",
  "panel.noWorkspace": "\u65E0\u5DE5\u4F5C\u533A",
  "panel.allSessions": "\u5168\u90E8\u4F1A\u8BDD",
  "panel.openTimeline": "\u6253\u5F00\u65F6\u95F4\u7EBF",
  "panel.nothing": "\u6CA1\u6709\u5185\u5BB9",
  "panel.earlierSummary": "\u66F4\u65E9\u7684 {count} \u4E2A\u4F1A\u8BDD",
  "panel.tags": "\u6807\u7B7E",
  "panel.filters": "\u7B5B\u9009",
  "panel.open": "\u6253\u5F00",
  "panel.noTags": "\u8FD8\u6CA1\u6709\u6807\u7B7E",
  "panel.tipTagsShort": "\u8FD8\u6CA1\u6709\u6807\u7B7E\u2014\u2014\u70B9\u4F1A\u8BDD\u4E0A\u7684\u6807\u7B7E\u56FE\u6807\u6DFB\u52A0\u3002",
  "panel.tipTagsReadOnly": "\u8FD8\u6CA1\u6709\u6807\u7B7E\u2014\u2014organizer \u6587\u6863\u4E0D\u53EF\u7528\uFF0C\u6807\u7B7E\u7F16\u8F91\u5DF2\u7981\u7528\u3002",
  "panel.clearFilters": "\u6E05\u9664",
  "panel.noTagMatch": "\u6CA1\u6709\u6807\u7B7E\u4E3A #{tag} \u7684\u4F1A\u8BDD",
  "panel.addTag": "\u6DFB\u52A0",
  "panel.tagPlaceholder": "\u6DFB\u52A0\u6807\u7B7E\u2026",
  "panel.done": "\u5B8C\u6210",
  "panel.removeTag": "\u79FB\u9664\u6807\u7B7E {tag}",
  "panel.tag": "\u6807\u7B7E",
  "panel.readOnly": "\u53EA\u8BFB",
  "panel.needs": "\u7B49\u5F85\u4F60\u5904\u7406",
  "panel.active": "\u8FDB\u884C\u4E2D",
  "panel.pinned": "\u5DF2\u56FA\u5B9A",
  "panel.results": "\u641C\u7D22\u7ED3\u679C",
  "panel.empty": "\u8FD8\u6CA1\u6709\u4F1A\u8BDD\u3002",
  "panel.noMatch": "\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD\u3002",
  "panel.loading": "\u6B63\u5728\u52A0\u8F7D\u2026",
  "panel.retry": "\u91CD\u8BD5",
  "panel.loadFailed": "\u65E0\u6CD5\u52A0\u8F7D organizer \u6587\u6863\uFF1B\u6807\u7B7E\u7F16\u8F91\u5DF2\u7981\u7528\uFF0C\u89C6\u56FE\u53D8\u66F4\u4E0D\u4F1A\u4FDD\u5B58\u3002",
  "panel.saveFailed": "\u89C6\u56FE\u504F\u597D\u4FDD\u5B58\u5931\u8D25\uFF1A{message}",
  "panel.actionFailed": "\u64CD\u4F5C\u5931\u8D25\uFF1A{message}",
  "panel.pin": "\u56FA\u5B9A",
  "panel.unpin": "\u53D6\u6D88\u56FA\u5B9A",
  "panel.archive": "\u5F52\u6863",
  "panel.unarchive": "\u53D6\u6D88\u5F52\u6863",
  "panel.archived": "\u5DF2\u5F52\u6863",
  "panel.unread": "\u672A\u8BFB",
  "panel.agentsRunning": "\u5B50\u4EE3\u7406\u8FD0\u884C\u4E2D",
  "panel.tagLimit": "\u6807\u7B7E\u5DF2\u8FBE\u4E0A\u9650\uFF0C{count} \u4E2A\u672A\u6DFB\u52A0\u3002",
  "panel.agentsTitle": "{running}/{total} \u4E2A\u5B50\u4EE3\u7406\u5728\u8FD0\u884C",
  "panel.archiveRunning": "\u8BE5\u4F1A\u8BDD\u4ECD\u6709\u8FD0\u884C\u4E2D\u7684\u5DE5\u4F5C\uFF08{detail}\uFF09\u3002\u505C\u6B62\u5E76\u5F52\u6863\u5417\uFF1F",
  "panel.runningWork": "\u8FD0\u884C\u4E2D\u7684\u5DE5\u4F5C",
  "panel.count": "{count}",
  "panel.hiddenArchived": "\u5DF2\u9690\u85CF {count} \u4E2A\u5F52\u6863\u4F1A\u8BDD",
  "panel.taggedCount": "{count} \u4E2A\u5E26\u6807\u7B7E\u4F1A\u8BDD"
};
var inject = ["slots", "sessions", "uiWorkspace", "locale", "layout", "shortcuts"];
var viewState = {
  query: "",
  /** Restored by the list body only; board columns scroll independently. */
  scrollTop: 0,
  filterTag: null
};
function relativeTime(timestamp, now) {
  const value = Number.isFinite(timestamp) ? timestamp : 0;
  if (value <= 0) return "";
  const seconds = Math.max(0, Math.round((now - value) / 1e3));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.round(months / 12)}y`;
}
function PanelIcon({ size = 16 }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "4.5", y: "2.5", width: "10", height: "3", rx: "1.5", fill: "currentColor", opacity: "0.35" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "4.5", y: "6.5", width: "10", height: "3", rx: "1.5", fill: "currentColor", opacity: "0.65" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "4.5", y: "10.5", width: "10", height: "3", rx: "1.5", fill: "currentColor" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "1.75", cy: "4", r: "1.25", fill: "currentColor" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "1.75", cy: "8", r: "1.25", fill: "currentColor" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "1.75", cy: "12", r: "1.25", fill: "currentColor" })
  ] });
}
function taggedCountLabel(count) {
  return `#${count > 99 ? "99+" : count}`;
}
function PanelTrailing({ wide, active, useSessions, t }) {
  const snapshot = (0, import_react.useSyncExternalStore)(store.subscribe, store.getSnapshot, store.getSnapshot);
  const list = useSessions((state) => state);
  (0, import_react.useEffect)(() => {
    if (store.getSnapshot().status === "idle") void store.load();
  }, []);
  const count = countTaggedRoots(list, snapshot.state?.tags);
  if (count === 0) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `so-trailingTags${active ? " active" : ""}`, children: [
    wide ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-trailingCount", "aria-hidden": "true", children: taggedCountLabel(count) }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-trailingDot", "aria-hidden": "true" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-srOnly", children: t("panel.taggedCount", { count }) })
  ] });
}
function Chevron({ className }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("svg", { className, viewBox: "0 0 12 12", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M2.5 4.5 6 8l3.5-3.5", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }) });
}
function TagChip({ tag, active = false, onClick, onRemove, t }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `so-tag${active ? " active" : ""}`, children: [
    onClick === void 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
      "#",
      tag
    ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "so-tagLabel", title: tag, onClick, children: [
      "#",
      tag
    ] }),
    onRemove !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      "button",
      {
        type: "button",
        className: "so-tagRemove",
        "aria-label": t("panel.removeTag", { tag }),
        onClick: onRemove,
        children: "\xD7"
      }
    )
  ] });
}
function TagEditor({ sessionId, tags, t, onAdd, onRemove, onClose }) {
  const [draft, setDraft] = (0, import_react.useState)("");
  const submit = () => {
    const value = draft.trim();
    if (value === "") return;
    setDraft("");
    void onAdd(sessionId, value);
  };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-tagEditor", children: [
    tags.map((tag) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "so-tag", children: [
      "#",
      tag,
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: "so-tagRemove",
          "aria-label": t("panel.removeTag", { tag }),
          onClick: () => {
            void onRemove(sessionId, tag);
          },
          children: "\xD7"
        }
      )
    ] }, tag)),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      "input",
      {
        className: "so-tagInput",
        value: draft,
        placeholder: t("panel.tagPlaceholder"),
        "aria-label": t("panel.tagPlaceholder"),
        autoFocus: true,
        onChange: (event) => {
          setDraft(event.target.value);
        },
        onKeyDown: (event) => {
          event.stopPropagation();
          if (event.key === "Enter") submit();
          if (event.key === "Escape") onClose();
        }
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "so-mini", onClick: submit, children: t("panel.addTag") }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "so-mini", onClick: onClose, children: t("panel.done") })
  ] });
}
function TagGlyph() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: "14", height: "14", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7.1 2.6h4.7l1.6 1.6v4.7l-5.6 5.6a1 1 0 0 1-1.4 0L2.5 10.6a1 1 0 0 1 0-1.4z", stroke: "currentColor", strokeWidth: "1.4", strokeLinejoin: "round" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "10.4", cy: "5.6", r: "1", fill: "currentColor" })
  ] });
}
function PinGlyph({ filled = false }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("svg", { width: "14", height: "14", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "path",
    {
      d: "M4.5 2.5h7v10.8l-3.5-2.4-3.5 2.4z",
      stroke: "currentColor",
      strokeWidth: "1.4",
      strokeLinejoin: "round",
      fill: filled ? "currentColor" : "none"
    }
  ) });
}
function ArchiveGlyph() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { width: "14", height: "14", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "2.5", y: "3", width: "11", height: "2.6", rx: "0.6", stroke: "currentColor", strokeWidth: "1.3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M3.6 5.6v7.4h8.8V5.6M6.4 8.2h3.2", stroke: "currentColor", strokeWidth: "1.3", strokeLinecap: "round", strokeLinejoin: "round" })
  ] });
}
function SessionRow({ row, t, current, highlight = false, handlers, onFilterTag, filterTag, readOnly = false }) {
  const state = rowState(row);
  const run = runKind(row);
  const dotClass = state === "needs" ? "pending" : state === "running" ? run === "own" ? "running" : "agents" : state === "unread" ? "unread" : "";
  const indicator = dotClass === "pending" ? t("panel.needs") : dotClass === "running" ? t("panel.active") : dotClass === "agents" ? t("panel.agentsRunning") : dotClass === "unread" ? t("panel.unread") : "";
  const hint = sessionHint(row);
  const shownTags = row.tags.slice(0, 3);
  const overflow = row.tags.length - shownTags.length;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "div",
    {
      className: `so-row${current ? " current" : ""}${highlight ? " highlight" : ""}`,
      "data-session-id": row.id,
      role: "button",
      tabIndex: 0,
      "aria-label": `${t("panel.title")}: ${row.title}`,
      onClick: () => {
        handlers.onOpen(row.id);
      },
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handlers.onOpen(row.id);
          return;
        }
        if (event.key === "t") {
          event.preventDefault();
          handlers.onEditTags(row.id);
          return;
        }
        if (event.key === "e") {
          event.preventDefault();
          if (row.archived) handlers.onUnarchive(row.id);
          else handlers.onArchive(row.id);
          return;
        }
        if (event.key === "p") {
          event.preventDefault();
          if (row.pinned) handlers.onUnpin(row.id);
          else handlers.onPin(row.id);
        }
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `so-dot ${dotClass}`, role: "img", "aria-label": indicator, title: indicator }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-rowTitle", children: row.title }),
        row.tags.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "span",
          {
            className: "so-tags",
            onClick: (event) => {
              event.stopPropagation();
            },
            onKeyDown: (event) => {
              event.stopPropagation();
            },
            children: [
              shownTags.map((tag) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                TagChip,
                {
                  tag,
                  active: filterTag === tagKey(tag),
                  t,
                  onClick: (event) => {
                    event.stopPropagation();
                    onFilterTag(tagKey(tag));
                  }
                },
                tag
              )),
              overflow > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "so-tagMore", children: [
                "+",
                overflow
              ] })
            ]
          }
        ),
        hint !== "" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-rowHint", title: row.cwd || row.workspace?.path || "", children: hint }),
        row.agents !== null && row.agents !== void 0 && row.agents.running > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "span",
          {
            className: `so-agentBadge${row.agents.running > 0 ? " on" : ""}`,
            title: t("panel.agentsTitle", { running: row.agents.running, total: row.agents.total }),
            children: [
              row.agents.running,
              "/",
              row.agents.total
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-rowTime", children: relativeTime(row.session.updatedAt, row.now) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
          "span",
          {
            className: "so-rowActions",
            onClick: (event) => {
              event.stopPropagation();
            },
            onKeyDown: (event) => {
              event.stopPropagation();
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "so-iconButton",
                  title: readOnly ? t("panel.readOnly") : t("panel.tag"),
                  "aria-label": readOnly ? t("panel.readOnly") : t("panel.tag"),
                  disabled: readOnly,
                  onClick: () => {
                    handlers.onEditTags(row.id);
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TagGlyph, {})
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "so-iconButton",
                  title: row.pinned ? t("panel.unpin") : t("panel.pin"),
                  "aria-label": row.pinned ? t("panel.unpin") : t("panel.pin"),
                  onClick: () => {
                    if (row.pinned) handlers.onUnpin(row.id);
                    else handlers.onPin(row.id);
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(PinGlyph, { filled: row.pinned })
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                "button",
                {
                  type: "button",
                  className: "so-iconButton",
                  title: row.archived ? t("panel.unarchive") : t("panel.archive"),
                  "aria-label": row.archived ? t("panel.unarchive") : t("panel.archive"),
                  onClick: () => {
                    if (row.archived) handlers.onUnarchive(row.id);
                    else handlers.onArchive(row.id);
                  },
                  children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(ArchiveGlyph, {})
                }
              )
            ]
          }
        )
      ]
    }
  );
}
function BoardCard({ row, t, tone, onOpen, onFilterTag, filterTag, onEditTags, readOnly = false }) {
  const hint = sessionHint(row);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    "div",
    {
      className: `so-card${tone === void 0 ? "" : ` ${tone}`}`,
      role: "button",
      tabIndex: 0,
      "aria-label": `${t("panel.title")}: ${row.title}`,
      onClick: () => {
        onOpen(row.id);
      },
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(row.id);
        }
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-cardTitle", children: row.title }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-cardMeta", children: [
          row.tags.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "span",
            {
              className: "so-cardTags",
              onClick: (event) => {
                event.stopPropagation();
              },
              onKeyDown: (event) => {
                event.stopPropagation();
              },
              children: [
                row.tags.slice(0, 3).map((tag) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                  TagChip,
                  {
                    tag,
                    active: filterTag === tagKey(tag),
                    t,
                    onClick: (event) => {
                      event.stopPropagation();
                      onFilterTag(tagKey(tag));
                    }
                  },
                  tag
                )),
                row.tags.length > 3 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "so-tagMore", children: [
                  "+",
                  row.tags.length - 3
                ] })
              ]
            }
          ),
          hint !== "" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-cardHint", title: row.cwd || row.workspace?.path || "", children: hint }),
          row.agents !== null && row.agents !== void 0 && row.agents.running > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "span",
            {
              className: `so-agentBadge${row.agents.running > 0 ? " on" : ""}`,
              title: t("panel.agentsTitle", { running: row.agents.running, total: row.agents.total }),
              children: [
                row.agents.running,
                "/",
                row.agents.total
              ]
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-cardTime", children: relativeTime(row.session.updatedAt, row.now) }),
          row.pinned && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-cardPin", title: t("panel.pinned"), children: "\u25C6" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "so-iconButton so-cardTag",
              title: readOnly ? t("panel.readOnly") : t("panel.tag"),
              "aria-label": readOnly ? t("panel.readOnly") : t("panel.tag"),
              disabled: readOnly,
              onClick: (event) => {
                event.stopPropagation();
                onEditTags(row.id);
              },
              onKeyDown: (event) => {
                event.stopPropagation();
              },
              children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(TagGlyph, {})
            }
          )
        ] })
      ]
    }
  );
}
function Section({ section, t, collapsed, onToggle, isStatic = false, virtual = false, tone, children }) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "so-section", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: `so-sectionHead${virtual ? " virtual" : ""}`, children: [
      isStatic ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-chevronSpacer", "aria-hidden": "true" }) : /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "button",
        {
          type: "button",
          className: "so-chevronButton",
          "aria-expanded": !collapsed,
          "aria-label": section.title,
          onClick: onToggle,
          children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Chevron, { className: `so-chevron${collapsed ? " collapsed" : ""}` })
        }
      ),
      tone !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `so-toneDot ${tone}`, "aria-hidden": "true" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-sectionTitle", children: section.title }),
      section.path !== "" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-sectionPath", children: displayPath(section.path) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-sectionCount", children: section.count }),
      (section.pending ?? 0) > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-sectionFlag warn", title: t("panel.needs"), children: section.pending }),
      (section.running ?? 0) > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-sectionFlag ok", title: t("panel.active"), children: section.running })
    ] }),
    !collapsed && children
  ] });
}
function SessionsPanel({
  t,
  useSessions,
  useSessionStatus,
  useWorkspaces,
  openSession,
  pinSession,
  unpinSession,
  archiveSession,
  unarchiveSession,
  selectPanel
}) {
  const snapshot = (0, import_react.useSyncExternalStore)(store.subscribe, store.getSnapshot);
  const readOnly = snapshot.writable !== true;
  const list = useSessions((state2) => state2);
  const statuses = useSessionStatus((state2) => state2);
  const archivedSessionIds = useWorkspaces((state2) => state2.archivedSessionIds);
  const pinnedSessionIds = useWorkspaces((state2) => state2.pinnedSessionIds);
  const workspaceItems = useWorkspaces((state2) => state2.items);
  const [query, setQuery] = (0, import_react.useState)(viewState.query);
  const [filterTag, setFilterTag] = (0, import_react.useState)(viewState.filterTag);
  const [tagEditor, setTagEditor] = (0, import_react.useState)(null);
  const [activeResultId, setActiveResultId] = (0, import_react.useState)(null);
  const [now, setNow] = (0, import_react.useState)(() => Date.now());
  const [actionError, setActionError] = (0, import_react.useState)(null);
  const [tagNotice, setTagNotice] = (0, import_react.useState)(null);
  const bodyRef = (0, import_react.useRef)(null);
  (0, import_react.useEffect)(() => {
    if (store.getSnapshot().status === "idle") void store.load();
    const onFocus = () => {
      void store.refreshTags();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  (0, import_react.useEffect)(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 6e4);
    return () => {
      clearInterval(timer);
    };
  }, []);
  (0, import_react.useEffect)(() => {
    if (snapshot.status === "ready" && bodyRef.current !== null) bodyRef.current.scrollTop = viewState.scrollTop;
  }, [snapshot.status]);
  const archivedSet = (0, import_react.useMemo)(() => new Set(archivedSessionIds ?? []), [archivedSessionIds]);
  const pinnedSet = (0, import_react.useMemo)(() => new Set(pinnedSessionIds ?? []), [pinnedSessionIds]);
  const workspaceBySession = (0, import_react.useMemo)(() => {
    const map = /* @__PURE__ */ new Map();
    for (const workspace of workspaceItems ?? []) {
      for (const sessionId of workspace.sessionIds ?? []) map.set(sessionId, workspace);
    }
    return map;
  }, [workspaceItems]);
  const sessions = (0, import_react.useMemo)(() => selectSessions(list), [list]);
  const agents = (0, import_react.useMemo)(() => buildAgentCounts(list), [list]);
  const state = snapshot.state ?? emptyState();
  const tags = state.tags;
  const prefs = state.prefs;
  const groupBy = prefs.groupBy;
  const view = viewOf(prefs);
  const showArchived = prefs.archived;
  const collapsed = (0, import_react.useMemo)(() => new Set(prefs.collapsed), [prefs.collapsed]);
  const tagsOf = (sessionId) => tags[sessionId] ?? [];
  const rows = (0, import_react.useMemo)(() => buildRows({
    sessions,
    archived: archivedSet,
    pinned: pinnedSet,
    workspaceBySession,
    tags,
    showArchived,
    query,
    filterTag,
    statuses,
    agents,
    now
  }), [sessions, archivedSet, pinnedSet, workspaceBySession, tags, showArchived, query, filterTag, statuses, agents, now]);
  const tagCounts = (0, import_react.useMemo)(() => buildTagCounts({
    sessions,
    tags,
    archived: archivedSet,
    showArchived,
    filterTag
  }), [sessions, tags, archivedSet, showArchived, filterTag]);
  const searching = query.trim() !== "";
  const focus = (0, import_react.useMemo)(() => buildAttention(rows.rows), [rows]);
  const stream = (0, import_react.useMemo)(() => buildStream({
    rows: rows.rows,
    focus,
    groupBy,
    now,
    t,
    workspaceItems
  }), [rows, focus, groupBy, now, t, workspaceItems]);
  const boardColumns = (0, import_react.useMemo)(
    () => view === "board" ? buildBoard({ rows: rows.rows, now, t }) : [],
    [rows, view, now, t]
  );
  const currentId = sessions.find((summary) => (summary.retainedBy?.mainView ?? 0) > 0)?.id;
  const errorText = (error) => error instanceof Error ? error.message : String(error);
  const toggleSection = (key) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    store.savePrefs({ ...prefs, collapsed: [...next] });
  };
  const updatePrefs = (patch) => store.savePrefs({ ...prefs, ...patch });
  const toggleFilterTag = (tag) => {
    const key = tagKey(tag);
    const next = filterTag === key ? null : key;
    viewState.filterTag = next;
    setFilterTag(next);
  };
  const clearFilters = () => {
    viewState.filterTag = null;
    setFilterTag(null);
  };
  const mutateTags = async (sessionId, operation) => {
    setActionError(null);
    setTagNotice(null);
    try {
      const result = await store.changeTags(sessionId, operation);
      setTagNotice(result.dropped > 0 ? t("panel.tagLimit", { count: result.dropped }) : null);
    } catch (error) {
      setActionError(errorText(error));
    }
  };
  const runAction = async (action, id) => {
    setActionError(null);
    try {
      await action(id);
    } catch (error) {
      setActionError(errorText(error));
    }
  };
  const archiveOne = async (id) => {
    setActionError(null);
    const wasCurrent = id === currentId;
    const result = await archiveSessionWithConfirmation(id, {
      archiveSession,
      confirm: (message) => typeof window !== "undefined" && typeof window.confirm === "function" && window.confirm(message),
      t
    });
    if (result.error !== void 0) {
      setActionError(errorText(result.error));
      return;
    }
    if (result.archived && wasCurrent) selectPanel();
  };
  const handlers = {
    onOpen: (id) => {
      try {
        openSession(id);
      } catch (error) {
        setActionError(errorText(error));
      }
    },
    onEditTags: (id) => {
      if (!readOnly) setTagEditor((current) => current === id ? null : id);
    },
    onPin: (id) => {
      void runAction(pinSession, id);
    },
    onUnpin: (id) => {
      void runAction(unpinSession, id);
    },
    onArchive: (id) => {
      void archiveOne(id);
    },
    onUnarchive: (id) => {
      void runAction(unarchiveSession, id);
    }
  };
  const onSearchKeyDown = (event) => {
    if (event.key === "Escape") {
      viewState.query = "";
      setQuery("");
      setActiveResultId(null);
      return;
    }
    if (rows.rows.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const index = rows.rows.findIndex((row) => row.id === activeResultId);
      const nextIndex = index === -1 ? delta === 1 ? 0 : rows.rows.length - 1 : (index + delta + rows.rows.length) % rows.rows.length;
      setActiveResultId(rows.rows[nextIndex].id);
      return;
    }
    if (event.key === "Enter" && activeResultId !== null) {
      event.preventDefault();
      if (rows.rows.some((row) => row.id === activeResultId)) handlers.onOpen(activeResultId);
    }
  };
  (0, import_react.useEffect)(() => {
    if (activeResultId === null || bodyRef.current === null) return;
    const element = bodyRef.current.querySelector(`[data-session-id="${CSS.escape(activeResultId)}"]`);
    element?.scrollIntoView({ block: "nearest" });
  }, [activeResultId]);
  const renderTagEditor = (row) => !readOnly && tagEditor === row.id ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    TagEditor,
    {
      sessionId: row.id,
      tags: row.tags,
      t,
      onAdd: (id, tag) => mutateTags(id, { add: [tag] }),
      onRemove: (id, tag) => mutateTags(id, { remove: [tag] }),
      onClose: () => {
        setTagEditor(null);
      }
    }
  ) : null;
  const renderBoardCard = (row, tone) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_react.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
      BoardCard,
      {
        row,
        t,
        tone,
        onOpen: handlers.onOpen,
        onFilterTag: toggleFilterTag,
        filterTag,
        onEditTags: handlers.onEditTags,
        readOnly
      }
    ),
    renderTagEditor(row)
  ] }, row.id);
  const editorHosts = /* @__PURE__ */ new Set();
  const renderRows = (rowList, highlightId = null, hidden = false) => rowList.map((row) => {
    const showEditor = !readOnly && !hidden && tagEditor === row.id && !editorHosts.has(row.id);
    if (showEditor) editorHosts.add(row.id);
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_react.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        SessionRow,
        {
          row,
          t,
          current: row.id === currentId,
          highlight: row.id === highlightId,
          handlers,
          onFilterTag: toggleFilterTag,
          filterTag,
          readOnly
        }
      ),
      showEditor && renderTagEditor(row)
    ] }, row.id);
  });
  const selectedTagLabel = filterTag === null ? "" : tagCounts.find(([key]) => key === filterTag)?.[1].label ?? filterTag;
  const emptyMessage = filterTag !== null ? t("panel.noTagMatch", { tag: selectedTagLabel }) : t("panel.empty");
  const showEmpty = !searching && rows.rows.length === 0 && rows.archivedHidden === 0 && snapshot.status === "ready";
  if (snapshot.status !== "ready") {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-page", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-empty", children: t("panel.loading") }) });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-page", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("header", { className: "so-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-headRow", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h1", { className: "so-title", children: t("panel.title") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-count", children: t("panel.count", { count: rows.rows.length }) }),
        rows.archivedHidden > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "so-count", children: [
          "\xB7 ",
          t("panel.hiddenArchived", { count: rows.archivedHidden })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-spacer" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-searchWrap", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("svg", { className: "so-searchIcon", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "7", cy: "7", r: "4.5", stroke: "currentColor", strokeWidth: "1.5" }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "m10.5 10.5 3 3", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              className: "so-search",
              type: "search",
              value: query,
              placeholder: t("panel.searchPlaceholder"),
              "aria-label": t("panel.searchPlaceholder"),
              onChange: (event) => {
                viewState.query = event.target.value;
                setQuery(event.target.value);
                setActiveResultId(null);
              },
              onKeyDown: onSearchKeyDown
            }
          )
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "so-check", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "input",
            {
              type: "checkbox",
              checked: showArchived,
              onChange: (event) => {
                updatePrefs({ archived: event.target.checked });
              }
            }
          ),
          t("panel.showArchived")
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-viewRow", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-segment", role: "group", "aria-label": t("panel.view"), children: VIEW_OPTIONS.map((option) => {
          const active = option.kind === "board" ? view === "board" : view === "list" && groupBy === option.groupBy;
          return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: `so-segmentButton${active ? " active" : ""}`,
              "aria-pressed": active,
              onClick: () => {
                updatePrefs(option.kind === "board" ? { view: option.kind } : { view: option.kind, groupBy: option.groupBy });
              },
              children: t(option.labelKey)
            },
            option.kind === "board" ? "board" : option.groupBy
          );
        }) }),
        tagCounts.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-hint", children: t(readOnly ? "panel.tipTagsReadOnly" : "panel.tipTagsShort") }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-tagFilter", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-filterLabel", children: t("panel.tags") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-tagScroll", children: tagCounts.map(([key, entry]) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            TagChip,
            {
              tag: entry.label,
              active: filterTag === key,
              t,
              onClick: () => {
                toggleFilterTag(key);
              }
            },
            key
          )) }),
          filterTag !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "so-mini", onClick: clearFilters, children: t("panel.clearFilters") })
        ] })
      ] }),
      snapshot.loadError !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "so-notice muted", children: [
        t("panel.loadFailed"),
        " ",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "so-mini", onClick: () => {
          void store.load();
        }, children: t("panel.retry") })
      ] }),
      snapshot.error !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("p", { className: "so-notice", children: [
        t("panel.saveFailed", { message: snapshot.error }),
        " ",
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "so-mini", onClick: () => {
          void store.flushPrefs();
        }, children: t("panel.retry") })
      ] }),
      tagNotice !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "so-notice muted", children: tagNotice }),
      actionError !== null && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "so-notice", children: t("panel.actionFailed", { message: actionError }) })
    ] }),
    view === "board" && !searching ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-board", children: showEmpty ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-empty", children: emptyMessage }) : boardColumns.map((column) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "so-column", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-columnHead", children: [
        column.tone !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `so-toneDot ${column.tone}`, "aria-hidden": "true" }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-columnTitle", children: column.title }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "so-columnCount", children: column.rows.length })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-columnBody", children: column.summary ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
        (column.pinned ?? []).map((row) => renderBoardCard(row, column.tone)),
        column.rest > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "so-summaryCard", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t("panel.earlierSummary", { count: column.rest }) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            "button",
            {
              type: "button",
              className: "so-mini",
              onClick: () => {
                updatePrefs({ view: "list", groupBy: TIMELINE_GROUP });
              },
              children: t("panel.openTimeline")
            }
          )
        ] }),
        column.rows.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "so-columnEmpty", children: t("panel.nothing") })
      ] }) : column.rows.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "so-columnEmpty", children: t("panel.nothing") }) : column.rows.map((row) => renderBoardCard(row, column.tone)) })
    ] }, column.key)) }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
      "div",
      {
        className: "so-body",
        ref: bodyRef,
        onScroll: (event) => {
          viewState.scrollTop = event.currentTarget.scrollTop;
        },
        children: [
          searching && rows.rows.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            Section,
            {
              section: { key: "results", title: t("panel.results"), path: "", count: rows.rows.length },
              t,
              collapsed: false,
              onToggle: () => {
              },
              isStatic: true,
              children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-rows", children: renderRows(rows.rows, activeResultId) })
            }
          ),
          !searching && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
            [
              { key: "needs", title: t("panel.needs"), rows: focus.needs, tone: "warn" },
              { key: "active", title: t("panel.active"), rows: focus.active, tone: "ok" },
              { key: "pinned", title: t("panel.pinned"), rows: focus.pinned, tone: "brand" }
            ].filter((entry) => entry.rows.length > 0).map((entry) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              Section,
              {
                section: { key: entry.key, title: entry.title, path: "", count: entry.rows.length },
                t,
                collapsed: collapsed.has(entry.key),
                onToggle: () => {
                  toggleSection(entry.key);
                },
                tone: entry.tone,
                virtual: true,
                children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-rows", children: renderRows(entry.rows, null, collapsed.has(entry.key)) })
              },
              entry.key
            )),
            stream.map((section) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
              Section,
              {
                section,
                t,
                collapsed: collapsed.has(section.key),
                onToggle: () => {
                  toggleSection(section.key);
                },
                children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-rows", children: renderRows(section.rows, null, collapsed.has(section.key)) })
              },
              section.key
            ))
          ] }),
          showEmpty && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-empty", children: emptyMessage }),
          !showEmpty && searching && rows.rows.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "so-empty", children: t("panel.noMatch") })
        ]
      }
    )
  ] });
}
function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), "dsh-session-organizer: dictionaries");
  const ensureLoaded = () => {
    if (store.getSnapshot().status === "idle") void store.load();
  };
  ctx.inject(["sessionPanelActivities"], (scope) => {
    scope.effect(() => scope.sessionPanelActivities.register({
      id: "session-organizer-tags",
      // After subagents (200), sidechat (220), and shared tasks (250).
      order: 260,
      title: () => t("panel.tags"),
      observe: (sessionId) => {
        ensureLoaded();
        const key = String(sessionId);
        let cachedTags;
        let cached = [];
        return {
          getSnapshot: () => {
            const tags = store.getSnapshot().state?.tags?.[key];
            if (tags !== cachedTags) {
              cachedTags = tags;
              cached = tagActivityItems(tags);
            }
            return cached;
          },
          subscribe: (listener) => store.subscribe(listener)
        };
      }
    }), "dsh-session-organizer: session panel tags");
  });
  ctx.slots.inject("main", () => ctx.slots.register({
    name: "main",
    key: PANEL_ID,
    locale: NS,
    inject: () => ({
      openSession: (sessionId) => {
        ctx.uiWorkspace.openSession(sessionId);
      },
      pinSession: (sessionId) => ctx.uiWorkspace.pinSession(sessionId),
      unpinSession: (sessionId) => ctx.uiWorkspace.unpinSession(sessionId),
      archiveSession: (sessionId, options) => ctx.uiWorkspace.archiveSession(sessionId, options),
      unarchiveSession: (sessionId) => ctx.uiWorkspace.unarchiveSession(sessionId),
      selectPanel: () => {
        ctx.layout.selectPanel(PANEL_ID);
      }
    })
  }, SessionsPanel));
  const openPanel = () => {
    ctx.layout.selectPanel(PANEL_ID);
  };
  const boardSelected = () => {
    try {
      return ctx.layout?.panelInfo?.getSnapshot?.()?.activePanelId === PANEL_ID;
    } catch {
      return false;
    }
  };
  const togglePanel = () => {
    if (boardSelected()) ctx.layout.selectPanel(null);
    else openPanel();
  };
  ctx.effect(() => {
    try {
      if (typeof ctx.shortcuts?.register !== "function") return () => {
      };
      const dispose = ctx.shortcuts.register({
        id: "session-organizer.open",
        label: () => t("shortcut.open"),
        aliases: ["all sessions", "sessions", "open sessions"],
        defaults: {
          "desktop:macos": { code: "Period", modifiers: ["primary"] },
          "desktop:windows": { code: "Period", modifiers: ["primary"] },
          "desktop:linux": { code: "Period", modifiers: ["primary"] }
        },
        regions: ["page", "editable"],
        modals: [],
        resolve: () => ({ status: "handled", run: togglePanel })
      });
      return typeof dispose === "function" ? dispose : () => {
      };
    } catch (error) {
      ctx.logger?.warn?.(`dsh-session-organizer: cannot register the open shortcut: ${error instanceof Error ? error.message : String(error)}`);
      return () => {
      };
    }
  }, "dsh-session-organizer: open shortcut");
  ctx.effect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {
    };
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== ".") return;
      event.preventDefault();
      togglePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, "dsh-session-organizer: open shortcut fallback");
  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist",
    id: PANEL_ID,
    order: 20,
    label: () => t("panel.label"),
    locale: NS
  }, PanelIcon));
  ctx.slots.inject("sidebar.panellist.trailing", () => ctx.slots.register({
    name: "sidebar.panellist.trailing",
    id: PANEL_ID,
    order: 20,
    locale: NS
  }, PanelTrailing));
}

    return module.exports;
  },
  meta: () => ({ stylesheets: { "src/client/styles.css": { text: () => "\n.so-page { height:100%; min-height:0; display:flex; flex-direction:column; color:var(--dsw-alias-label-primary); font-size:13px; }\n.so-head { flex:none; display:flex; flex-direction:column; gap:10px; padding:max(20px, var(--dsh-frame-top-clearance, 20px)) clamp(16px,4vw,40px) 12px; border-bottom:1px solid var(--dsw-alias-border-l1); }\n.so-headRow { display:flex; align-items:center; flex-wrap:wrap; row-gap:8px; gap:10px; min-width:0; }\n.so-searchWrap { position:relative; flex:1 1 260px; max-width:440px; min-width:200px; display:flex; align-items:center; }\n.so-searchIcon { position:absolute; left:9px; top:50%; transform:translateY(-50%); width:13px; height:13px; color:var(--dsw-alias-label-secondary); pointer-events:none; }\n.so-segment { display:flex; flex-wrap:wrap; gap:4px; }\n.so-segmentButton { height:24px; padding:0 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:var(--dsw-radius-xs); background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }\n.so-segmentButton.active { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }\n.so-segmentButton:disabled, .so-check input:disabled { opacity:.5; cursor:default; }\n.so-chevronButton:disabled, .so-mini:disabled { opacity:.4; cursor:default; }\n.so-iconButton:disabled { opacity:.4; cursor:default; }\n.so-hint { margin:0; font-size:12px; color:var(--dsw-alias-label-secondary); }\n.so-toneDot { flex:none; width:6px; height:6px; border-radius:50%; }\n.so-toneDot.warn { background:var(--dsw-alias-state-warn-primary); }\n.so-toneDot.ok { background:var(--dsw-alias-state-success-primary); }\n.so-toneDot.brand { background:var(--dsw-alias-brand-primary); }\n.so-row.highlight { background:var(--dsw-alias-bg-layer-2); outline:1px solid var(--dsw-alias-border-l2); outline-offset:-1px; }\n.so-viewRow { display:flex; align-items:center; flex-wrap:wrap; row-gap:6px; gap:10px; min-width:0; }\n.so-tagFilter { display:flex; align-items:center; gap:8px; flex:1 1 auto; min-width:0; }\n.so-tagScroll { display:flex; align-items:center; gap:6px; flex:1 1 auto; min-width:0; overflow-x:auto; padding-bottom:2px; }\n.so-rowActions { display:inline-flex; align-items:center; gap:2px; flex:none; opacity:.4; }\n.so-row:hover .so-rowActions, .so-row:focus-within .so-rowActions { opacity:1; }\n@media (hover:none) { .so-rowActions { opacity:1; } }\n@media (max-width: 720px) { .so-rowHint { display:none; } .so-tags { max-width:40%; } }\n.so-iconButton { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; padding:0; border:0; border-radius:var(--dsw-radius-xs); background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }\n.so-iconButton:hover { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }\n.so-trailingTags { position:relative; flex:none; display:inline-flex; align-items:center; justify-content:center; font-size:11px; line-height:16px; color:inherit; font-variant-numeric:tabular-nums; white-space:nowrap; }\n.so-trailingTags.active { color:var(--dsw-alias-brand-primary); }\n.so-trailingCount { font-variant-numeric:tabular-nums; }\n.so-trailingDot { flex:none; width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-brand-primary); }\n.so-title { margin:0; font-size:16px; font-weight:600; line-height:22px; }\n.so-count { font-size:12px; color:var(--dsw-alias-label-secondary); }\n.so-spacer { flex:1 1 auto; }\n.so-check { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--dsw-alias-label-secondary); cursor:pointer; user-select:none; white-space:nowrap; }\n.so-check input { margin:0; accent-color:var(--dsw-alias-brand-primary); }\n.so-search { flex:1 1 auto; min-width:0; width:100%; height:30px; padding:0 10px 0 30px; border:1px solid var(--dsw-alias-border-l4); border-radius:var(--dsw-radius-sm); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; }\n.so-search:focus { border-color:var(--dsw-alias-brand-primary); }\n.so-filterLabel { font-size:11px; color:var(--dsw-alias-label-secondary); }\n.so-notice { margin:0; font-size:12px; color:var(--dsw-alias-state-error-primary); }\n.so-notice.muted { color:var(--dsw-alias-label-secondary); }\n.so-body { flex:1 1 auto; min-height:0; overflow:auto; padding:8px clamp(10px,3vw,30px) 40px; }\n.so-section { margin-top:12px; }\n.so-sectionHead { display:flex; align-items:center; gap:6px; width:100%; padding:5px 8px; border:0; border-radius:var(--dsw-radius-sm); background:transparent; color:inherit; font:inherit; text-align:left; }\n.so-sectionHead:hover { background:var(--dsw-alias-bg-layer-2); }\n.so-chevronButton { flex:none; display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; padding:0; border:0; border-radius:var(--dsw-radius-xs); background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }\n.so-chevronButton:hover { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }\n.so-chevron { flex:none; width:12px; height:12px; transition:transform .12s ease; }\n.so-chevron.collapsed { transform:rotate(-90deg); }\n.so-chevronSpacer { flex:none; width:20px; height:20px; }\n.so-sectionTitle { font-size:12px; font-weight:600; letter-spacing:.02em; }\n.so-sectionHead.virtual .so-sectionTitle { font-size:11px; letter-spacing:.07em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }\n.so-sectionPath { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; color:var(--dsw-alias-label-secondary); }\n.so-sectionCount { flex:none; font-size:11px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }\n.so-sectionFlag { flex:none; min-width:15px; height:15px; padding:0 3px; border:1px solid currentColor; border-radius:999px; font-size:10px; line-height:13px; text-align:center; font-variant-numeric:tabular-nums; }\n.so-sectionFlag.warn { color:var(--dsw-alias-state-warn-primary); }\n.so-sectionFlag.ok { color:var(--dsw-alias-state-success-primary); }\n.so-rows { display:flex; flex-direction:column; }\n.so-row { display:flex; align-items:center; gap:8px; min-width:0; padding:5px 8px 5px 24px; border-radius:var(--dsw-radius-sm); cursor:pointer; }\n.so-row:hover { background:var(--dsw-alias-bg-layer-2); }\n.so-row.current { background:var(--dsw-alias-bg-layer-2); }\n.so-dot { flex:none; width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-state-idle-primary); }\n.so-dot.running { background:var(--dsw-alias-state-success-primary); }\n.so-dot.pending { background:var(--dsw-alias-state-warn-primary); }\n.so-dot.unread { background:var(--dsw-alias-brand-primary); }\n.so-dot.agents { background:var(--dsw-alias-brand-primary); }\n.so-rowTitle { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n.so-rowHint { flex:0 1 auto; max-width:28%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; color:var(--dsw-alias-label-secondary); }\n.so-rowTime { flex:none; font-size:11px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }\n.so-mini { height:22px; padding:0 6px; border:0; border-radius:var(--dsw-radius-xs); background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; }\n.so-mini:hover { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }\n.so-tags { display:flex; align-items:center; gap:4px; flex:none; max-width:30%; overflow:hidden; }\n.so-tag { display:inline-flex; align-items:center; gap:2px; height:18px; padding:0 6px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; }\n.so-tag:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); }\n.so-tag.active { color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }\n.so-tagLabel { border:0; background:transparent; color:inherit; font:inherit; font-size:11px; cursor:pointer; padding:0; }\n.so-tagRemove { border:0; background:transparent; color:inherit; font:inherit; font-size:11px; cursor:pointer; padding:0 0 0 2px; }\n.so-tagMore { flex:none; font-size:10px; color:var(--dsw-alias-label-secondary); }\n.so-tagEditor { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:4px 8px 8px 32px; }\n.so-tagInput { height:24px; min-width:120px; padding:0 8px; border:1px solid var(--dsw-alias-brand-primary); border-radius:var(--dsw-radius-xs); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; }\n.so-board { flex:1 1 auto; min-height:0; display:flex; gap:12px; overflow-x:auto; padding:12px clamp(10px,3vw,30px) 20px; }\n.so-column { flex:1 1 240px; min-width:230px; max-width:380px; display:flex; flex-direction:column; min-height:0; }\n.so-columnHead { flex:none; display:flex; align-items:center; gap:6px; padding:2px 6px 8px; }\n.so-columnTitle { font-size:12px; font-weight:600; letter-spacing:.02em; }\n.so-columnCount { font-size:11px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }\n.so-columnBody { flex:1 1 auto; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding:0 2px 8px; }\n.so-card { flex:none; display:flex; flex-direction:column; gap:5px; padding:8px 10px; border:1px solid var(--dsw-alias-border-l4); border-left:3px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-sm); background:var(--dsw-alias-bg-layer-1); cursor:pointer; }\n.so-card:hover { border-color:var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }\n.so-card.warn { border-left-color:var(--dsw-alias-state-warn-primary); }\n.so-card.ok { border-left-color:var(--dsw-alias-state-success-primary); }\n.so-card.idle { border-left-color:var(--dsw-alias-state-idle-primary); }\n.so-cardTitle { font-size:12.5px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n.so-cardMeta { display:flex; align-items:center; gap:4px; min-width:0; }\n.so-cardTags { display:flex; align-items:center; gap:3px; flex:none; max-width:55%; overflow:hidden; }\n.so-cardHint { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10.5px; color:var(--dsw-alias-label-secondary); }\n.so-cardTime { flex:none; font-size:10.5px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }\n.so-cardPin { flex:none; font-size:10px; color:var(--dsw-alias-brand-primary); }\n.so-cardTag { flex:none; }\n.so-agentBadge { flex:none; padding:0 5px; height:16px; line-height:14px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; font-size:10px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }\n.so-agentBadge.on { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }\n.so-summaryCard { flex:none; display:flex; flex-direction:column; gap:8px; padding:12px; border:1px dashed var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-sm); color:var(--dsw-alias-label-secondary); font-size:12px; }\n.so-columnEmpty { padding:16px 6px; font-size:11px; color:var(--dsw-alias-label-secondary); }\n.so-empty { padding:48px 12px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; }\n.so-srOnly { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0 0 0 0); clip-path:inset(50%); white-space:nowrap; border:0; }\n.so-search:focus-visible, .so-mini:focus-visible, .so-chevronButton:focus-visible, .so-row:focus-visible, .so-tag:focus-visible, .so-tagInput:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }\n" } } }),
});

