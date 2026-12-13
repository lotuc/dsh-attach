/**
 * Pure view derivations for the organizer panel.
 *
 * Everything here is a function of its arguments: sessions, tags, filters,
 * time and translations are passed in, and nothing imports React or fetches.
 * The panel turns the results into rows, sections and board columns; tests
 * pin the partitioning so a view change cannot silently move a Session.
 */

import {
  DAY_BUCKET_TABLE,
  DAY_BUCKETS,
  TAG_GROUP,
  TIMELINE_GROUP,
  TODAY_BUCKET,
  WORKSPACE_GROUP,
  daySectionKey,
  normalizeTag,
  tagKey,
} from '../shared/document.js';
import { isSubagentSession } from '../shared/session.js';

/** Synthetic section for Sessions without tags. */
export const UNTAGGED_SECTION = 'synthetic:untagged';

/** Synthetic section for Sessions outside every workspace. */
export const NO_WORKSPACE_SECTION = 'synthetic:no-workspace';

/** @param {string} tag @returns {string} */
export function tagSectionKey(tag) {
  return `tag:${tagKey(tag)}`;
}

/** @param {string} id @returns {string} */
export function workspaceSectionKey(id) {
  return `workspace:${id}`;
}

/** @param {unknown} value @returns {string} */
export function text(value) {
  return typeof value === 'string' ? value : '';
}

/** @param {string} path @returns {string} */
export function normalizeSlashes(path) {
  return path.replace(/\\/g, '/');
}

/** @param {string} path @returns {string} */
export function basename(path) {
  const parts = normalizeSlashes(path).split('/').filter(part => part !== '');
  return parts.length === 0 ? path : parts[parts.length - 1];
}

/** The label a workspace contributes to a row or section. */
export function workspaceLabel(workspace) {
  return String(workspace?.title || basename(workspace?.path ?? ''));
}

/** @param {string} path @returns {string} */
export function displayPath(path) {
  return normalizeSlashes(path).replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

/**
 * The one-line location hint for a row or card: workspace title or basename,
 * otherwise the shortened cwd.
 * @param {object} row
 * @returns {string}
 */
export function sessionHint(row) {
  return row.workspace ? workspaceLabel(row.workspace) : displayPath(row.cwd);
}

/**
 * Which work, if any, is running: the Session's own turn or its subagents.
 * @param {object} row
 * @returns {'own' | 'agents' | null}
 */
export function runKind(row) {
  if (row.status?.running === true || row.session.running === true) return 'own';
  if ((row.agents?.running ?? 0) > 0) return 'agents';
  return null;
}

/** Whether a row's own turn or any of its subagents is running. */
export function rowRunning(row) {
  return runKind(row) !== null;
}

/**
 * One priority for a row: pending interaction, running turn/subagents, unread,
 * idle. Attention lenses, the board and the row indicator all use it.
 * @param {object} row
 * @returns {'needs'|'running'|'unread'|'idle'}
 */
export function rowState(row) {
  // DSH may omit the field or set it to null when nothing is pending.
  if (row.status?.pendingInteraction != null) return 'needs';
  if (rowRunning(row)) return 'running';
  if (row.status?.completionUnread === true) return 'unread';
  return 'idle';
}

/**
 * Whether a Session is visible under the archive preference.
 * @param {string} sessionId
 * @param {Set<string>} archived
 * @param {boolean} showArchived
 * @returns {boolean}
 */
export function isVisibleSession(sessionId, archived, showArchived) {
  return showArchived || !archived.has(sessionId);
}

/** @param {number} timestamp @param {number} now @returns {'today'|'yesterday'|'week'|'earlier'} */
export function dayBucket(timestamp, now) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const age = timestamp - start.getTime();
  for (const bucket of DAY_BUCKET_TABLE) {
    if (age >= bucket.startOffsetMs) return bucket.key;
  }
  return DAY_BUCKET_TABLE[DAY_BUCKET_TABLE.length - 1].key;
}

/**
 * A rendered Session row: the DSH summary plus the attributes the panel uses.
 * @typedef {object} Row
 * @property {string} id
 * @property {object} session
 * @property {string} title
 * @property {string} cwd
 * @property {object|null} workspace
 * @property {string[]} tags
 * @property {boolean} archived
 * @property {boolean} pinned
 * @property {object|undefined} status
 * @property {{ total: number, running: number }|null} agents
 * @property {number} now
 */

/**
 * The root, non-blank Sessions the panel lists. Subagent rows never reach the
 * view model from here.
 * @param {{ ids: string[], byId: Record<string, object> } | null | undefined} list
 * @returns {object[]}
 */
export function selectSessions(list) {
  const ids = Array.isArray(list?.ids) ? list.ids : [];
  const byId = list?.byId ?? {};
  const output = [];
  for (const id of ids) {
    const summary = byId[id];
    if (summary === undefined || summary.blank === true) continue;
    if (isSubagentSession(summary)) continue;
    output.push(summary);
  }
  return output;
}

/**
 * The Session panel's Tags activity item for each tag on one Session.
 *
 * The store already holds normalized tags, so this re-applies the shared
 * normalization for callers that pass raw values and to keep the item id
 * stable across case variants: two tags that share a `tagKey` become one item.
 * Tags are settled (`inactive`) work, so the panel lists them as history.
 * @param {readonly string[] | null | undefined} tags
 * @returns {Array<{ id: string, status: 'inactive', text: string, time: null }>}
 */
export function tagActivityItems(tags) {
  const items = [];
  const seen = new Set();
  for (const raw of Array.isArray(tags) ? tags : []) {
    const tag = normalizeTag(raw);
    if (tag === '') continue;
    const key = tagKey(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ id: tag, status: 'inactive', text: `#${tag}`, time: null });
  }
  return items;
}

/**
 * How many root Sessions the panel lists carry at least one tag. The sidebar
 * badge and the panel agree on the Session set because both start from
 * `selectSessions`; blank, subagent and missing rows never count.
 * @param {{ ids: string[], byId: Record<string, object> } | null | undefined} list
 * @param {Record<string, string[]> | null | undefined} tags
 * @returns {number}
 */
export function countTaggedRoots(list, tags) {
  const bySession = tags ?? {};
  let count = 0;
  for (const summary of selectSessions(list)) {
    const rowTags = bySession[summary.id];
    if (!Array.isArray(rowTags)) continue;
    if (rowTags.some(tag => normalizeTag(tag) !== '')) count += 1;
  }
  return count;
}

/**
 * Root-session subagent counts from the Client's full session list.
 *
 * The panel only lists root Sessions, so each root's `{ total, running }` is
 * derived here: every `origin === 'subagent'` row is counted under the first
 * non-subagent ancestor found by walking `parentId`. A fork keeps its parent
 * link but is not a subagent, so its own subagents count under the fork. Rows
 * whose parent is missing, and cycles, cannot be attributed to a root and are
 * ignored.
 * @param {{ ids?: string[], byId?: Record<string, object> } | null | undefined} list
 * @returns {Record<string, { total: number, running: number }>}
 */
export function buildAgentCounts(list) {
  const ids = Array.isArray(list?.ids) ? list.ids : [];
  const byId = list?.byId ?? {};
  const summaries = new Map();
  const rows = [];
  for (const id of ids) {
    const summary = byId[id];
    if (summary === null || typeof summary !== 'object') continue;
    summaries.set(id, summary);
    rows.push(summary);
  }
  const rootOf = (sessionId) => {
    let current = summaries.get(sessionId);
    const seen = new Set();
    while (current !== undefined && isSubagentSession(current)) {
      const currentId = typeof current.id === 'string' ? current.id : '';
      if (currentId === '' || seen.has(currentId)) return null;
      seen.add(currentId);
      const parentId = typeof current.parentId === 'string' && current.parentId !== ''
        ? current.parentId
        : null;
      current = parentId === null ? undefined : summaries.get(parentId);
    }
    return typeof current?.id === 'string' ? current.id : null;
  };
  const counts = {};
  for (const summary of rows) {
    if (!isSubagentSession(summary)) continue;
    const id = typeof summary.id === 'string' ? summary.id : '';
    if (id === '') continue;
    const root = rootOf(id);
    if (root === null) continue;
    const entry = counts[root] ?? { total: 0, running: 0 };
    entry.total += 1;
    if (summary.running === true) entry.running += 1;
    counts[root] = entry;
  }
  return counts;
}

/**
 * Filter and enrich the Session list into sorted rows.
 * `sessions` must be root, non-blank Sessions; the caller excludes subagents.
 * @param {{ sessions: object[], archived: Set<string>, pinned: Set<string>,
 *   workspaceBySession: Map<string, object>, tags: Record<string, string[]>,
 *   showArchived: boolean, query: string, filterTag: string | null,
 *   statuses: Map<string, object>, agents: Record<string, object>, now: number }} input
 * @returns {{ rows: Row[], archivedHidden: number }}
 */
export function buildRows({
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
  now,
}) {
  const needle = query.trim().toLowerCase();
  const wanted = filterTag === null ? null : tagKey(filterTag);
  const output = [];
  let archivedHidden = 0;
  for (const summary of sessions) {
    const id = summary.id;
    if (!isVisibleSession(id, archived, showArchived)) { archivedHidden += 1; continue; }
    const isArchived = archived.has(id);
    const workspace = workspaceBySession.get(id) ?? null;
    const rowTags = tags[id] ?? [];
    const title = text(summary.title).trim() || text(summary.displayTitle) || id;
    const cwd = text(summary.cwd);
    if (needle !== '') {
      const haystack = `${title} ${cwd} ${workspace === null ? '' : `${workspace.title ?? ''} ${workspace.path ?? ''}`} ${rowTags.join(' ')}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    if (wanted !== null && !rowTags.some(tag => tagKey(tag) === wanted)) continue;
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
      now,
    });
  }
  output.sort((left, right) => (Number(right.session.updatedAt) || 0) - (Number(left.session.updatedAt) || 0));
  return { rows: output, archivedHidden };
}

/**
 * Count tags across the visible (non-hidden-archived) Sessions. A selected tag
 * with zero visible rows is kept so the filter UI can show and clear it.
 * @param {{ sessions: object[], tags: Record<string, string[]>, archived: Set<string>,
 *   showArchived: boolean, filterTag: string | null }} input
 * @returns {Array<[string, { label: string, count: number }]>}
 */
export function buildTagCounts({ sessions, tags, archived, showArchived, filterTag }) {
  const wanted = filterTag === null ? null : tagKey(filterTag);
  const map = new Map();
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
  return [...map.entries()]
    .sort((left, right) => right[1].count - left[1].count || left[1].label.localeCompare(right[1].label));
}

/**
 * Split rows into the attention lenses. Pending work wins over running work,
 * and a pinned row that already needs attention is not repeated.
 * @param {object[]} rows
 * @returns {{ needs: object[], active: object[], pinned: object[] }}
 */
export function buildAttention(rows) {
  const needs = [];
  const active = [];
  const pinned = [];
  const shown = new Set();
  for (const row of rows) {
    const state = rowState(row);
    if (state === 'needs') { needs.push(row); shown.add(row.id); }
    else if (state === 'running') { active.push(row); shown.add(row.id); }
  }
  for (const row of rows) {
    if (row.pinned && !shown.has(row.id)) pinned.push(row);
  }
  return { needs, active, pinned };
}

/**
 * One rendered list section.
 * @typedef {object} StreamSection
 * @property {string} key
 * @property {string} title
 * @property {string} path
 * @property {number} count
 * @property {Row[]} rows
 * @property {boolean} virtual
 * @property {number} pending
 * @property {number} running
 */

/**
 * Build the list sections for the active grouping. Attention rows are
 * excluded because the panel renders them first.

 * @param {{ rows: object[], focus: { needs: object[], active: object[], pinned: object[] },
 *   groupBy: string, now: number, t: (key: string) => string, workspaceItems: object[] }} input
 * @returns {StreamSection[]}
 */
export function buildStream({ rows, focus, groupBy, now, t, workspaceItems }) {
  const attention = new Set();
  for (const row of [...focus.needs, ...focus.active, ...focus.pinned]) attention.add(row.id);
  const source = attention.size === 0 ? rows : rows.filter(row => !attention.has(row.id));
  const sections = [];
  const summarize = (sectionRows) => {
    let pending = 0;
    let running = 0;
    for (const row of sectionRows) {
      const state = rowState(row);
      if (state === 'needs') pending += 1;
      else if (state === 'running') running += 1;
    }
    return { pending, running };
  };
  const push = (key, title, path, sectionRows, virtual = false) => {
    sections.push({ key, title, path, count: sectionRows.length, rows: sectionRows, virtual, ...summarize(sectionRows) });
  };

  if (groupBy === TIMELINE_GROUP) {
    const buckets = Object.fromEntries(DAY_BUCKETS.map(bucket => [bucket, []]));
    for (const row of source) buckets[dayBucket(Number(row.session.updatedAt) || 0, now)].push(row);
    for (const bucket of DAY_BUCKETS) {
      if (buckets[bucket].length === 0) continue;
      push(daySectionKey(bucket), t(`panel.day.${bucket}`), '', buckets[bucket]);
    }
    return sections;
  }

  if (groupBy === TAG_GROUP) {
    const groups = new Map();
    const untagged = [];
    for (const row of source) {
      if (row.tags.length === 0) { untagged.push(row); continue; }
      for (const tag of row.tags) {
        const key = tagKey(tag);
        const entry = groups.get(key) ?? { label: tag, rows: [] };
        entry.rows.push(row);
        groups.set(key, entry);
      }
    }
    const ordered = [...groups.entries()].sort((left, right) =>
      right[1].rows.length - left[1].rows.length || left[1].label.localeCompare(right[1].label));
    for (const [key, entry] of ordered) push(tagSectionKey(key), `#${entry.label}`, '', entry.rows);
    if (untagged.length > 0) push(UNTAGGED_SECTION, t('panel.untagged'), '', untagged);
    return sections;
  }

  if (groupBy === WORKSPACE_GROUP) {
    const byWorkspace = new Map();
    const loose = [];
    for (const row of source) {
      const workspace = row.workspace;
      if (workspace === null || workspace === undefined) { loose.push(row); continue; }
      const id = workspace.workspaceId;
      const entry = byWorkspace.get(id) ?? { workspace, rows: [] };
      entry.rows.push(row);
      byWorkspace.set(id, entry);
    }
    const ordered = [...byWorkspace.values()].sort((left, right) => {
      const leftIndex = (workspaceItems ?? []).findIndex(item => item.workspaceId === left.workspace.workspaceId);
      const rightIndex = (workspaceItems ?? []).findIndex(item => item.workspaceId === right.workspace.workspaceId);
      return leftIndex - rightIndex;
    });
    for (const entry of ordered) {
      const id = entry.workspace.workspaceId;
      push(workspaceSectionKey(id), workspaceLabel(entry.workspace), String(entry.workspace.path ?? ''), entry.rows);
    }
    if (loose.length > 0) push(NO_WORKSPACE_SECTION, t('panel.noWorkspace'), '', loose);
    return sections;
  }

  if (source.length > 0) push('all', t('panel.allSessions'), '', source);
  return sections;
}

/**
 * One board column.
 * @typedef {object} BoardColumn
 * @property {string} key
 * @property {string} title
 * @property {string|undefined} tone
 * @property {Row[]} rows - the full partition
 * @property {boolean} [summary]
 * @property {Row[]} [pinned] - the subset of `rows` rendered for Earlier
 * @property {number} [rest] - earlier rows not rendered as cards
 */

/**
 * Build the board's state columns. `Earlier.rows` is the entire earlier
 * partition; `pinned` is the subset rendered as cards and `rest` is the
 * remainder opened through the Timeline.

 * @param {{ rows: object[], now: number, t: (key: string) => string }} input
 * @returns {BoardColumn[]}
 */
export function buildBoard({ rows, now, t }) {
  const needs = [];
  const active = [];
  const today = [];
  const earlier = [];
  for (const row of rows) {
    const state = rowState(row);
    if (state === 'needs') needs.push(row);
    else if (state === 'running') active.push(row);
    else if (dayBucket(Number(row.session.updatedAt) || 0, now) === TODAY_BUCKET) today.push(row);
    else earlier.push(row);
  }
  return [
    { key: 'needs', title: t('panel.needs'), tone: 'warn', rows: needs },
    { key: 'active', title: t('panel.active'), tone: 'ok', rows: active },
    { key: 'today', title: t('panel.day.today'), tone: 'idle', rows: today },
    {
      key: 'earlier',
      title: t('panel.day.earlier'),
      tone: undefined,
      rows: earlier,
      summary: true,
      pinned: earlier.filter(row => row.pinned),
      rest: earlier.length - earlier.filter(row => row.pinned).length,
    },
  ];
}
