import { basename } from 'node:path';

import { oneLine, sanitizeText } from './transcript.js';
import { formatAge } from './format.js';

const SESSION_TITLE_WIDTH = 30;
// detail (flex), agents, age — the age column stays last so every row ends at
// the same right edge. Detail is blank on idle rows; the section says it.
const SESSION_COLUMNS = Object.freeze([
  { width: 22, align: 'left', flex: true, ellipsis: 'middle' },
  { width: 8, align: 'right' },
  { width: 8, align: 'right' },
]);

const IDLE_COLLAPSE_THRESHOLD = 20;

/**
 * Whether the first open should fold a long Idle history.
 * Only when there is something active to show and the Session the user came
 * from is not itself hidden in that group.
 *
 * @param {{idle: number, active: number, currentIsIdle?: boolean}} counts
 * @returns {boolean}
 */
export function shouldCollapseIdle({ idle, active, currentIsIdle = false }) {
  return idle > IDLE_COLLAPSE_THRESHOLD && active > 0 && currentIsIdle !== true;
}

const SECTIONS = Object.freeze([

  { key: 'needs', title: 'Needs you' },
  { key: 'working', title: 'Working' },
  { key: 'finished', title: 'Finished' },
  { key: 'idle', title: 'Idle' },
]);

/** Human-facing session label. */
export function sessionLabel(session) {
  const id = typeof session?.sessionId === 'string' ? session.sessionId : '';
  return oneLine(
    sanitizeText(
      typeof session?.title === 'string' && session.title.trim() !== ''
        ? session.title
        : `(untitled) ${id.slice(0, 8)}`,
    ),
  );
}

function workspaceLabel(workspace, cwd) {
  const title = typeof workspace?.title === 'string' ? workspace.title.trim() : '';
  if (title !== '') return sanitizeText(title);
  const path = typeof workspace?.path === 'string' && workspace.path !== '' ? workspace.path : cwd;
  if (path === '') return 'No workspace';
  return sanitizeText(basename(path) || 'Workspace');
}

/** Render a Session's selected model without assuming a provider/model shape. */
function modelLabel(model) {
  if (typeof model === 'string') return sanitizeText(model);
  if (model === null || typeof model !== 'object') return '';
  const provider = typeof model.provider === 'string' ? model.provider : '';
  const id = typeof model.model === 'string' ? model.model : '';
  if (provider !== '' && id !== '') return sanitizeText(`${provider}/${id}`);
  return sanitizeText(id !== '' ? id : provider);
}

/**
 * Normalize the Host's pending interaction envelope.
 *
 * @param {unknown} value
 * @returns {{kind: string, toolName: string|null, at: number, count: number}|null}
 */
function normalizePending(value) {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const kind = value.kind === 'question'
    ? 'question'
    : value.kind === 'approval'
      ? 'approval'
      : value.kind === 'plan review'
        ? 'plan review'
        : 'needs you';
  return {
    kind,
    toolName: typeof value.toolName === 'string' && value.toolName.trim() !== '' ? sanitizeText(value.toolName) : null,
    at: Number(value.at) || 0,
    count: Math.max(1, Number(value.count) || 1),
  };
}

/** Normalize the Host's last-completed-turn envelope. */
function normalizeLastTurn(value) {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const turn = Number(value.turn);
  if (!Number.isSafeInteger(turn) || turn < 0) return null;
  return { turn, at: Number(value.at) || 0, failed: value.failed === true };
}

function pendingDetail(pending) {
  if (pending === null) return '';
  const tool = pending.toolName === null ? '' : ` · ${pending.toolName}`;
  const more = pending.count > 1 ? ` +${pending.count - 1}` : '';
  return `${pending.kind}${tool}${more}`;
}

function statusDetail(status, pending) {
  switch (status) {
    case 'needs':
      return pendingDetail(pending) || 'needs you';
    case 'working':
      return 'running';
    case 'finished':
      return 'done';
    case 'failed':
      return 'failed';
    default:
      return 'idle';
  }
}

function statusLabel(status) {
  switch (status) {
    case 'needs':
      return 'needs you';
    case 'working':
      return 'working';
    case 'finished':
      return 'done';
    case 'failed':
      return 'failed';
    default:
      return 'idle';
  }
}

/**
 * Derive the board status for one Session. Precedence must match the Web
 * sidebar: pending interaction > running > unread completion > idle.
 */
function deriveStatus({ pending, working, unread, failed, statusSupported }) {
  if (statusSupported && pending !== null) return 'needs';
  if (working) return 'working';
  if (statusSupported && unread) return failed ? 'failed' : 'finished';
  return 'idle';
}

function compareRows(section) {
  return (left, right) => {
    if (left.current !== right.current) return left.current ? -1 : 1;
    if (left.archived !== right.archived) return left.archived ? 1 : -1;
    if (section === 'needs') {
      const byWait = (left.pending?.at ?? 0) - (right.pending?.at ?? 0);
      if (byWait !== 0) return byWait;
    } else if (section === 'finished') {
      if (left.status !== right.status) return left.status === 'failed' ? -1 : 1;
      const byEnd = (right.lastTurn?.at ?? 0) - (left.lastTurn?.at ?? 0);
      if (byEnd !== 0) return byEnd;
    } else if (left.pinned !== right.pinned) {
      return left.pinned ? -1 : 1;
    }
    return right.updatedAt - left.updatedAt;
  };
}

/**
 * Build the attention-first board shown by the Sessions picker.
 *
 * Rows are grouped by what needs the user, not by project. A group disappears
 * when it has no rows. `statusSupported` is the Host capability flag; without
 * it the board degrades to Working / Idle exactly as older Hosts behaved.
 *
 * @param {{
 *   sessions?: object[],
 *   workspaceView?: object|null,
 *   allSessions?: object[],
 *   currentSessionId?: string|number|null,
 *   includeArchived?: boolean,
 *   filter?: 'all'|'needs'|'working'|'finished'|'idle',
 *   statusSupported?: boolean,
 * }} [options]
 * @returns {{items: object[], rows: object[], counts: {needs:number, working:number, finished:number, idle:number, total:number}}}
 */
export function buildSessionBoard({
  sessions,
  workspaceView,
  allSessions = sessions,
  currentSessionId = null,
  includeArchived = false,
  filter = 'all',
  statusSupported = true,
} = {}) {
  sessions = Array.isArray(sessions) ? sessions : [];
  allSessions = Array.isArray(allSessions) ? allSessions : sessions;
  currentSessionId = currentSessionId === null ? null : String(currentSessionId);
  const archived = new Set((workspaceView?.archivedSessionIds ?? []).map(String));
  const pinned = new Set((workspaceView?.pinnedSessionIds ?? []).map(String));
  const visible = sessions.filter((session) => includeArchived || !archived.has(String(session.sessionId)));

  const workspaceBySession = new Map();
  for (const workspace of Array.isArray(workspaceView?.items) ? workspaceView.items : []) {
    for (const id of workspace.sessionIds ?? []) workspaceBySession.set(String(id), workspace);
  }

  const allById = new Map(allSessions.map((session) => [String(session.sessionId), session]));
  const subagentCounts = new Map();
  const subagentRunning = new Map();
  const rootCache = new Map();
  const rootOf = (id) => {
    if (rootCache.has(id)) return rootCache.get(id);
    let current = id;
    const seen = new Set();
    for (;;) {
      const session = allById.get(current);
      const parent = String(session?.parentSessionId ?? '');
      if (parent === '' || !allById.has(parent) || seen.has(parent)) break;
      seen.add(current);
      current = parent;
    }
    rootCache.set(id, current);
    return current;
  };
  for (const session of allSessions) {
    if (session.origin !== 'subagent') continue;
    const parent = String(session.parentSessionId ?? '');
    if (parent === '') continue;
    const root = rootOf(String(session.sessionId));
    const rootSession = allById.get(root);
    if (rootSession === undefined || rootSession.origin === 'subagent') continue;
    subagentCounts.set(root, (subagentCounts.get(root) ?? 0) + 1);
    if (session.running === true) subagentRunning.set(root, (subagentRunning.get(root) ?? 0) + 1);
  }

  const rows = visible.map((session) => {
    const id = String(session.sessionId);
    const workspace = workspaceBySession.get(id);
    const cwd = typeof session.cwd === 'string' && session.cwd !== '' ? session.cwd : workspace?.path ?? '';
    const path = workspace?.path ?? cwd;
    const agents = subagentCounts.get(id) ?? 0;
    const runningAgents = subagentRunning.get(id) ?? 0;
    const updatedAt = Number(session.updatedAt) || 0;
    const pendingKnown = statusSupported && session.pendingKnown === true;
    const pending = pendingKnown ? normalizePending(session.pending) : null;
    const lastTurn = statusSupported ? normalizeLastTurn(session.lastTurn) : null;
    const working = session.running === true || runningAgents > 0;
    const unread = statusSupported && session.unread === true && lastTurn !== null;
    const status = deriveStatus({
      pending,
      working,
      unread,
      failed: lastTurn?.failed === true,
      statusSupported,
    });
    // The age column answers the status's own question: how long has this been
    // waiting, how long ago did it finish, or when was it last active.
    const ageAt = status === 'needs' && pending !== null
      ? pending.at
      : (status === 'finished' || status === 'failed') && lastTurn !== null
        ? lastTurn.at
        : updatedAt;
    const age = formatAge(ageAt || updatedAt);
    const title = sessionLabel(session);
    const name = workspaceLabel(workspace, cwd);
    const pathLabel = path === '' ? '' : String(path);
    const isPinned = pinned.has(id);
    const isArchived = archived.has(id);
    const isCurrent = currentSessionId !== null && id === currentSessionId;
    const base = name.toLowerCase() === title.toLowerCase() ? title : `${title} · ${name}`;
    const label = `${base}${isPinned ? ' ◆' : ''}${isArchived ? ' · archived' : ''}`;
    const detail = statusDetail(status, pending);
    const model = modelLabel(session.model);
    const preset = typeof session.agentPreset === 'string' ? sanitizeText(session.agentPreset) : '';
    return {
      kind: 'session',
      flat: true,
      table: true,
      titleWidth: SESSION_TITLE_WIDTH,
      value: id,
      groupKey: status === 'failed' ? 'finished' : status,
      status,
      statusLabel: statusLabel(status),
      detail,
      running: working,
      current: isCurrent,
      pinned: isPinned,
      archived: isArchived,
      updatedAt,
      pending,
      pendingKnown,
      pendingComplete: statusSupported && session.pendingComplete === true,
      lastTurn,
      lastTurnKnown: statusSupported,
      unread,
      agents,
      runningAgents,
      model,
      agentPreset: preset,
      label,
      path: pathLabel,
      keywords: `${pathLabel} ${model} ${preset} ${detail} ${statusLabel(status)}`.trim(),
      columns: [
        { text: detail, ...SESSION_COLUMNS[0] },
        {
          text: agents > 0 ? `${runningAgents > 0 ? `${runningAgents}/${agents}` : agents}` : '',
          ...SESSION_COLUMNS[1],
        },
        { text: age === '—' ? 'unknown' : `${age} ago`, ...SESSION_COLUMNS[2] },
      ],
    };
  });

  const counts = { needs: 0, working: 0, finished: 0, idle: 0, total: rows.length };
  for (const row of rows) counts[row.groupKey] += 1;

  const items = [];
  for (const section of SECTIONS) {
    if (filter !== 'all' && filter !== section.key) continue;
    const sectionRows = rows.filter((row) => row.groupKey === section.key);
    if (sectionRows.length === 0) continue;
    sectionRows.sort(compareRows(section.key));
    items.push({
      kind: 'group',
      flat: true,
      groupKey: section.key,
      exclusive: true,
      tone: section.key,
      label: `${section.title} · ${sectionRows.length}`,
      value: `group:${section.key}`,
      running: section.key === 'working',
    });
    items.push(...sectionRows);
  }
  return { items, rows, counts };
}

/**
 * Multi-line read-only details for the picker preview. No transcript is
 * fetched: this only expands facts already on the `session.list` row.
 *
 * @param {object|null|undefined} item
 * @returns {string}
 */
export function sessionDetails(item) {
  if (item === null || item === undefined || item.kind !== 'session') return '';
  const lines = [item.label];
  if (typeof item.path === 'string' && item.path !== '') lines.push(`path      ${item.path}`);
  const preset = typeof item.agentPreset === 'string' && item.agentPreset !== '' ? item.agentPreset : '';
  const model = typeof item.model === 'string' ? item.model : '';
  const route = [preset, model].filter((part) => part !== '').join(' · ');
  if (route !== '') lines.push(`preset    ${route}`);
  if (item.agents > 0) {
    const agentText = item.runningAgents > 0
      ? `${item.runningAgents} running / ${item.agents} total`
      : `${item.agents} total`;
    lines.push(`agents    ${agentText}`);
  }
  const waiting = item.pending !== null && item.pending !== undefined
    ? ` · ${formatAge(item.pending.at)}`
    : '';
  const pendingCount = item.pending?.count > 1 ? ` · ${item.pending.count} pending` : '';
  const waitingFor = item.pending?.kind === 'approval'
    ? 'waiting for approval'
    : item.pending?.kind === 'plan review'
      ? 'waiting for plan review'
      : 'waiting for an answer';
  const status = item.status === 'needs' ? `${waitingFor}${pendingCount}` : item.statusLabel;
  lines.push(`status    ${status}${waiting}`);
  if (item.pending?.toolName) lines.push(`tool      ${item.pending.toolName}`);
  if (item.lastTurn !== null && item.lastTurn !== undefined) {
    const outcome = item.lastTurn.failed ? 'failed' : 'done';
    lines.push(`last turn ${outcome} · ${formatAge(item.lastTurn.at)} ago`);
  }
  if (typeof item.value === 'string' && item.value !== '') lines.push(`session   ${oneLine(item.value, 48)}`);
  return lines.map((line) => sanitizeText(line)).join('\n');
}
