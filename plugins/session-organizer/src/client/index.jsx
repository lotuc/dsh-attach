/**
 * `dsh-session-organizer` Client half.
 *
 * One full-page Sessions panel plus its sidebar launcher. Sessions are the
 * only entities: the page organizes them by state and time, and uses two
 * attributes for filtering and grouping — tags (owned and editable by this
 * plugin) and the DSH Workspace a session belongs to (read-only from DSH).
 *
 * Nothing here writes DSH state: pin/archive/open use public actions, and tags
 * live in `~/.dsh/session-organizer/state.json`.
 */
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { TIMELINE_GROUP, VIEW_OPTIONS, emptyState, tagKey, viewOf } from '../shared/document.js';
import { archiveSessionWithConfirmation } from './session-actions.js';
import { store } from './store.js';
import {
  buildAgentCounts,
  buildAttention,
  buildBoard,
  buildRows,
  buildStream,
  buildTagCounts,
  countTaggedRoots,
  displayPath,
  selectSessions,
  rowState,
  runKind,
  sessionHint,
  tagActivityItems,
} from './derive.js';

const PANEL_ID = 'session-organizer';
const NS = 'session-organizer';

const en = {
  'panel.label': 'All sessions',
  'shortcut.open': 'Toggle all sessions',
  'panel.title': 'Sessions',
  'panel.searchPlaceholder': 'Filter by title, tag, workspace or folder…',
  'panel.showArchived': 'Show archived',
  'panel.view': 'View',
  'panel.view.board': 'Board',
  'panel.group.day': 'Timeline',
  'panel.group.tag': 'Tags',
  'panel.group.workspace': 'Workspace',
  'panel.group.none': 'Flat',
  'panel.day.today': 'Today',
  'panel.day.yesterday': 'Yesterday',
  'panel.day.week': 'Last 7 days',
  'panel.day.earlier': 'Earlier',
  'panel.untagged': 'Untagged',
  'panel.noWorkspace': 'No workspace',
  'panel.allSessions': 'All sessions',
  'panel.openTimeline': 'Open timeline',
  'panel.nothing': 'Nothing here',
  'panel.earlierSummary': '{count} earlier sessions',
  'panel.tags': 'Tags',
  'panel.filters': 'Filters',
  'panel.open': 'Open',
  'panel.noTags': 'No tags yet',
  'panel.tipTagsShort': 'No tags yet — click the tag icon on a session to add one.',
  'panel.tipTagsReadOnly': 'No tags yet — tag editing is disabled while the organizer document is unavailable.',
  'panel.clearFilters': 'Clear',
  'panel.noTagMatch': 'No sessions tagged #{tag}',
  'panel.addTag': 'Add',
  'panel.tagPlaceholder': 'Add tag…',
  'panel.done': 'Done',
  'panel.removeTag': 'Remove tag {tag}',
  'panel.tag': 'Tag',
  'panel.readOnly': 'Read-only',
  'panel.needs': 'Needs you',
  'panel.active': 'Active',
  'panel.pinned': 'Pinned',
  'panel.results': 'Results',
  'panel.empty': 'No sessions yet.',
  'panel.noMatch': 'No session matches this filter.',
  'panel.loading': 'Loading…',
  'panel.retry': 'Retry',
  'panel.loadFailed': 'The organizer document could not be loaded; tag editing is disabled and view changes will not be saved.',
  'panel.saveFailed': 'View preferences could not be saved: {message}',
  'panel.actionFailed': 'Action failed: {message}',
  'panel.pin': 'Pin',
  'panel.unpin': 'Unpin',
  'panel.archive': 'Archive',
  'panel.unarchive': 'Unarchive',
  'panel.archived': 'Archived',
  'panel.unread': 'Unread',
  'panel.agentsRunning': 'Subagents running',
  'panel.tagLimit': 'Tag limit reached; {count} tag(s) were not added.',
  'panel.agentsTitle': '{running} of {total} subagents running',
  'panel.archiveRunning': 'This session still has running work ({detail}). Stop it and archive?',
  'panel.runningWork': 'running work',
  'panel.count': '{count}',
  'panel.hiddenArchived': '{count} archived hidden',
  'panel.taggedCount': '{count} tagged sessions',
};

const zh = {
  'panel.label': '全部会话',
  'shortcut.open': '切换全部会话',
  'panel.title': '会话',
  'panel.searchPlaceholder': '按标题、标签、工作区或目录过滤…',
  'panel.showArchived': '显示已归档',
  'panel.view': '视图',
  'panel.view.board': '看板',
  'panel.group.day': '时间线',
  'panel.group.tag': '标签',
  'panel.group.workspace': '工作区',
  'panel.group.none': '全部',
  'panel.day.today': '今天',
  'panel.day.yesterday': '昨天',
  'panel.day.week': '最近 7 天',
  'panel.day.earlier': '更早',
  'panel.untagged': '无标签',
  'panel.noWorkspace': '无工作区',
  'panel.allSessions': '全部会话',
  'panel.openTimeline': '打开时间线',
  'panel.nothing': '没有内容',
  'panel.earlierSummary': '更早的 {count} 个会话',
  'panel.tags': '标签',
  'panel.filters': '筛选',
  'panel.open': '打开',
  'panel.noTags': '还没有标签',
  'panel.tipTagsShort': '还没有标签——点会话上的标签图标添加。',
  'panel.tipTagsReadOnly': '还没有标签——organizer 文档不可用，标签编辑已禁用。',
  'panel.clearFilters': '清除',
  'panel.noTagMatch': '没有标签为 #{tag} 的会话',
  'panel.addTag': '添加',
  'panel.tagPlaceholder': '添加标签…',
  'panel.done': '完成',
  'panel.removeTag': '移除标签 {tag}',
  'panel.tag': '标签',
  'panel.readOnly': '只读',
  'panel.needs': '等待你处理',
  'panel.active': '进行中',
  'panel.pinned': '已固定',
  'panel.results': '搜索结果',
  'panel.empty': '还没有会话。',
  'panel.noMatch': '没有匹配的会话。',
  'panel.loading': '正在加载…',
  'panel.retry': '重试',
  'panel.loadFailed': '无法加载 organizer 文档；标签编辑已禁用，视图变更不会保存。',
  'panel.saveFailed': '视图偏好保存失败：{message}',
  'panel.actionFailed': '操作失败：{message}',
  'panel.pin': '固定',
  'panel.unpin': '取消固定',
  'panel.archive': '归档',
  'panel.unarchive': '取消归档',
  'panel.archived': '已归档',
  'panel.unread': '未读',
  'panel.agentsRunning': '子代理运行中',
  'panel.tagLimit': '标签已达上限，{count} 个未添加。',
  'panel.agentsTitle': '{running}/{total} 个子代理在运行',
  'panel.archiveRunning': '该会话仍有运行中的工作（{detail}）。停止并归档吗？',
  'panel.runningWork': '运行中的工作',
  'panel.count': '{count}',
  'panel.hiddenArchived': '已隐藏 {count} 个归档会话',
  'panel.taggedCount': '{count} 个带标签会话',
};

export const inject = ['slots', 'sessions', 'uiWorkspace', 'locale', 'layout', 'shortcuts'];
/** Panel view state that survives opening a session and coming back. */
const viewState = {
  query: '',
  /** Restored by the list body only; board columns scroll independently. */
  scrollTop: 0,
  filterTag: null,
};

/** @param {number} timestamp @param {number} now @returns {string} */
function relativeTime(timestamp, now) {
  const value = Number.isFinite(timestamp) ? timestamp : 0;
  if (value <= 0) return '';
  const seconds = Math.max(0, Math.round((now - value) / 1000));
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

/**
 * Sidebar launcher glyph: three bars fading in weight plus three leading dots,
 * drawn on the same 16×16 grid the sidebar asks for so no `size` is needed.
 * @param {{ size?: number }} [props]
 * @returns {import('react').ReactNode}
 */
function PanelIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="4.5" y="2.5" width="10" height="3" rx="1.5" fill="currentColor" opacity="0.35" />
      <rect x="4.5" y="6.5" width="10" height="3" rx="1.5" fill="currentColor" opacity="0.65" />
      <rect x="4.5" y="10.5" width="10" height="3" rx="1.5" fill="currentColor" />
      <circle cx="1.75" cy="4" r="1.25" fill="currentColor" />
      <circle cx="1.75" cy="8" r="1.25" fill="currentColor" />
      <circle cx="1.75" cy="12" r="1.25" fill="currentColor" />
    </svg>
  );
}

/**
 * Visible text for the wide sidebar row. The collapsed rail is only a few
 * pixels wide, so it shows `.so-trailingDot` instead and the sr-only text
 * carries the real count either way.
 * @param {number} count
 * @returns {string}
 */
function taggedCountLabel(count) {
  return `#${count > 99 ? '99+' : count}`;
}

/**
 * Trailing count in the sidebar panel row: how many root Sessions carry tags.
 * The visible count/dot is aria-hidden because the host row's `aria-describedby`
 * points at the trailing content; the `.so-srOnly` text is the description the
 * screen reader reads.
 * @param {{ wide: boolean, active: boolean,
 *   useSessions: (selector: (state: object) => any) => any,
 *   t: (key: string, params?: object) => string }} props
 */
function PanelTrailing({ wide, active, useSessions, t }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const list = useSessions(state => state);
  useEffect(() => {
    if (store.getSnapshot().status === 'idle') void store.load();
  }, []);
  const count = countTaggedRoots(list, snapshot.state?.tags);
  if (count === 0) return null;
  return (
    <span className={`so-trailingTags${active ? ' active' : ''}`}>
      {wide
        ? <span className="so-trailingCount" aria-hidden="true">{taggedCountLabel(count)}</span>
        : <span className="so-trailingDot" aria-hidden="true" />}
      <span className="so-srOnly">{t('panel.taggedCount', { count })}</span>
    </span>
  );
}

/** @param {{ className?: string }} props */
function Chevron({ className }) {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** One filter/row tag chip. */
function TagChip({ tag, active = false, onClick, onRemove, t }) {
  return (
    <span className={`so-tag${active ? ' active' : ''}`}>
      {onClick === undefined
        ? <span>#{tag}</span>
        : (
          <button type="button" className="so-tagLabel" title={tag} onClick={onClick}>
            #{tag}
          </button>
        )}
      {onRemove !== undefined && (
        <button
          type="button"
          className="so-tagRemove"
          aria-label={t('panel.removeTag', { tag })}
          onClick={onRemove}
        >
          ×
        </button>
      )}
    </span>
  );
}

/** Inline tag editor under one row. */
function TagEditor({ sessionId, tags, t, onAdd, onRemove, onClose }) {
  const [draft, setDraft] = useState('');
  const submit = () => {
    const value = draft.trim();
    if (value === '') return;
    setDraft('');
    void onAdd(sessionId, value);
  };
  return (
    <div className="so-tagEditor">
      {tags.map(tag => (
        <span key={tag} className="so-tag">
          #{tag}
          <button
            type="button"
            className="so-tagRemove"
            aria-label={t('panel.removeTag', { tag })}
            onClick={() => { void onRemove(sessionId, tag); }}
          >
            ×
          </button>
        </span>
      ))}
      <input
        className="so-tagInput"
        value={draft}
        placeholder={t('panel.tagPlaceholder')}
        aria-label={t('panel.tagPlaceholder')}
        autoFocus
        onChange={(event) => { setDraft(event.target.value); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') submit();
          if (event.key === 'Escape') onClose();
        }}
      />
      <button type="button" className="so-mini" onClick={submit}>{t('panel.addTag')}</button>
      <button type="button" className="so-mini" onClick={onClose}>{t('panel.done')}</button>
    </div>
  );
}

/** Small inline glyphs for the row actions. */
function TagGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M7.1 2.6h4.7l1.6 1.6v4.7l-5.6 5.6a1 1 0 0 1-1.4 0L2.5 10.6a1 1 0 0 1 0-1.4z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx="10.4" cy="5.6" r="1" fill="currentColor" />
    </svg>
  );
}

function PinGlyph({ filled = false }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 2.5h7v10.8l-3.5-2.4-3.5 2.4z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"
        fill={filled ? 'currentColor' : 'none'} />
    </svg>
  );
}

function ArchiveGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.5" y="3" width="11" height="2.6" rx="0.6" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.6 5.6v7.4h8.8V5.6M6.4 8.2h3.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** One session row. */
function SessionRow({ row, t, current, highlight = false, handlers, onFilterTag, filterTag, readOnly = false }) {
  const state = rowState(row);
  const run = runKind(row);
  const dotClass = state === 'needs'
    ? 'pending'
    : state === 'running' ? (run === 'own' ? 'running' : 'agents')
      : state === 'unread' ? 'unread' : '';
  const indicator = dotClass === 'pending'
    ? t('panel.needs')
    : dotClass === 'running' ? t('panel.active')
      : dotClass === 'agents' ? t('panel.agentsRunning')
        : dotClass === 'unread' ? t('panel.unread') : '';
  const hint = sessionHint(row);
  const shownTags = row.tags.slice(0, 3);
  const overflow = row.tags.length - shownTags.length;
  return (
    <div
      className={`so-row${current ? ' current' : ''}${highlight ? ' highlight' : ''}`}
      data-session-id={row.id}
      role="button"
      tabIndex={0}
      aria-label={`${t('panel.title')}: ${row.title}`}
      onClick={() => { handlers.onOpen(row.id); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); handlers.onOpen(row.id); return; }
        if (event.key === 't') { event.preventDefault(); handlers.onEditTags(row.id); return; }
        if (event.key === 'e') {
          event.preventDefault();
          if (row.archived) handlers.onUnarchive(row.id); else handlers.onArchive(row.id);
          return;
        }
        if (event.key === 'p') {
          event.preventDefault();
          if (row.pinned) handlers.onUnpin(row.id); else handlers.onPin(row.id);
        }
      }}
    >
      <span className={`so-dot ${dotClass}`} role="img" aria-label={indicator} title={indicator} />
      <span className="so-rowTitle">{row.title}</span>
      {row.tags.length > 0 && (
        <span className="so-tags" onClick={(event) => { event.stopPropagation(); }}
          onKeyDown={(event) => { event.stopPropagation(); }}>
          {shownTags.map(tag => (
            <TagChip
              key={tag}
              tag={tag}
              active={filterTag === tagKey(tag)}
              t={t}
              onClick={(event) => { event.stopPropagation(); onFilterTag(tagKey(tag)); }}
            />
          ))}
          {overflow > 0 && <span className="so-tagMore">+{overflow}</span>}
        </span>
      )}
      {hint !== '' && <span className="so-rowHint" title={row.cwd || row.workspace?.path || ''}>{hint}</span>}
      {row.agents !== null && row.agents !== undefined && row.agents.running > 0 && (
        <span className={`so-agentBadge${row.agents.running > 0 ? ' on' : ''}`}
          title={t('panel.agentsTitle', { running: row.agents.running, total: row.agents.total })}>
          {row.agents.running}/{row.agents.total}
        </span>
      )}
      <span className="so-rowTime">{relativeTime(row.session.updatedAt, row.now)}</span>
      <span className="so-rowActions" onClick={(event) => { event.stopPropagation(); }}
        onKeyDown={(event) => { event.stopPropagation(); }}>
        <button type="button" className="so-iconButton"
          title={readOnly ? t('panel.readOnly') : t('panel.tag')}
          aria-label={readOnly ? t('panel.readOnly') : t('panel.tag')}
          disabled={readOnly}
          onClick={() => { handlers.onEditTags(row.id); }}>
          <TagGlyph />
        </button>
        <button type="button" className="so-iconButton"
          title={row.pinned ? t('panel.unpin') : t('panel.pin')}
          aria-label={row.pinned ? t('panel.unpin') : t('panel.pin')}
          onClick={() => { if (row.pinned) handlers.onUnpin(row.id); else handlers.onPin(row.id); }}>
          <PinGlyph filled={row.pinned} />
        </button>
        <button type="button" className="so-iconButton"
          title={row.archived ? t('panel.unarchive') : t('panel.archive')}
          aria-label={row.archived ? t('panel.unarchive') : t('panel.archive')}
          onClick={() => { if (row.archived) handlers.onUnarchive(row.id); else handlers.onArchive(row.id); }}>
          <ArchiveGlyph />
        </button>
      </span>
    </div>
  );
}

/** One board card. */
function BoardCard({ row, t, tone, onOpen, onFilterTag, filterTag, onEditTags, readOnly = false }) {
  const hint = sessionHint(row);
  return (
    <div
      className={`so-card${tone === undefined ? '' : ` ${tone}`}`}
      role="button"
      tabIndex={0}
      aria-label={`${t('panel.title')}: ${row.title}`}
      onClick={() => { onOpen(row.id); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(row.id); }
      }}
    >
      <div className="so-cardTitle">{row.title}</div>
      <div className="so-cardMeta">
        {row.tags.length > 0 && (
          <span className="so-cardTags" onClick={(event) => { event.stopPropagation(); }}
            onKeyDown={(event) => { event.stopPropagation(); }}>
            {row.tags.slice(0, 3).map(tag => (
              <TagChip
                key={tag}
                tag={tag}
                active={filterTag === tagKey(tag)}
                t={t}
                onClick={(event) => { event.stopPropagation(); onFilterTag(tagKey(tag)); }}
              />
            ))}
            {row.tags.length > 3 && <span className="so-tagMore">+{row.tags.length - 3}</span>}
          </span>
        )}
        {hint !== '' && <span className="so-cardHint" title={row.cwd || row.workspace?.path || ''}>{hint}</span>}
        {row.agents !== null && row.agents !== undefined && row.agents.running > 0 && (
          <span className={`so-agentBadge${row.agents.running > 0 ? ' on' : ''}`}
            title={t('panel.agentsTitle', { running: row.agents.running, total: row.agents.total })}>
            {row.agents.running}/{row.agents.total}
          </span>
        )}
        <span className="so-cardTime">{relativeTime(row.session.updatedAt, row.now)}</span>
        {row.pinned && <span className="so-cardPin" title={t('panel.pinned')}>◆</span>}
        <button type="button" className="so-iconButton so-cardTag"
          title={readOnly ? t('panel.readOnly') : t('panel.tag')}
          aria-label={readOnly ? t('panel.readOnly') : t('panel.tag')}
          disabled={readOnly}
          onClick={(event) => { event.stopPropagation(); onEditTags(row.id); }}
          onKeyDown={(event) => { event.stopPropagation(); }}>
          <TagGlyph />
        </button>
      </div>
    </div>
  );
}

/** One collapsible section. */
function Section({ section, t, collapsed, onToggle, isStatic = false, virtual = false, tone, children }) {
  return (
    <section className="so-section">
      <div className={`so-sectionHead${virtual ? ' virtual' : ''}`}>
        {isStatic
          ? <span className="so-chevronSpacer" aria-hidden="true" />
          : (
            <button type="button" className="so-chevronButton" aria-expanded={!collapsed}
              aria-label={section.title} onClick={onToggle}>
              <Chevron className={`so-chevron${collapsed ? ' collapsed' : ''}`} />
            </button>
          )}
        {tone !== undefined && <span className={`so-toneDot ${tone}`} aria-hidden="true" />}
        <span className="so-sectionTitle">{section.title}</span>
        {section.path !== '' && <span className="so-sectionPath">{displayPath(section.path)}</span>}
        <span className="so-sectionCount">{section.count}</span>
        {(section.pending ?? 0) > 0 && (
          <span className="so-sectionFlag warn" title={t('panel.needs')}>{section.pending}</span>
        )}
        {(section.running ?? 0) > 0 && (
          <span className="so-sectionFlag ok" title={t('panel.active')}>{section.running}</span>
        )}
      </div>
      {!collapsed && children}
    </section>
  );
}

/**
 * @typedef {object} WorkspaceItem
 * @property {string} workspaceId
 * @property {string} title
 * @property {string} path
 * @property {string[]} sessionIds
 */

/**
 * @typedef {object} SessionsPanelProps
 * @property {(key: string, params?: object) => string} t
 * @property {(selector: (state: { ids: string[], byId: Record<string, object> }) => any) => any} useSessions
 * @property {(selector: (state: Map<string, object>) => any) => any} useSessionStatus
 * @property {(selector: (state: { archivedSessionIds: string[], pinnedSessionIds: string[], items: object[] }) => any) => any} useWorkspaces
 * @property {(id: string) => void} openSession
 * @property {(id: string) => Promise<unknown>} pinSession
 * @property {(id: string) => Promise<unknown>} unpinSession
 * @property {(id: string, options?: object) => Promise<unknown>} archiveSession
 * @property {(id: string) => Promise<unknown>} unarchiveSession
 * @property {() => void} selectPanel
 */

/**
 * The full-page Sessions panel.
 *
 * Composition only: it reads the store snapshot, calls the pure functions in
 * `derive.js`, and renders. Tag/preference writes go through the store; DSH
 * actions (open, pin, archive, select) arrive as props.
 * @param {SessionsPanelProps} props
 */
function SessionsPanel({
  t, useSessions, useSessionStatus, useWorkspaces,
  openSession, pinSession, unpinSession, archiveSession, unarchiveSession, selectPanel,
}) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const readOnly = snapshot.writable !== true;
  const list = useSessions(state => state);
  const statuses = useSessionStatus(state => state);
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds);
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds);
  const workspaceItems = useWorkspaces(state => state.items);
  const [query, setQuery] = useState(viewState.query);
  const [filterTag, setFilterTag] = useState(viewState.filterTag);
  const [tagEditor, setTagEditor] = useState(null);
  const [activeResultId, setActiveResultId] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [actionError, setActionError] = useState(null);
  const [tagNotice, setTagNotice] = useState(null);
  const bodyRef = useRef(null);

  useEffect(() => {
    if (store.getSnapshot().status === 'idle') void store.load();
    const onFocus = () => { void store.refreshTags(); };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 60_000);
    return () => { clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (snapshot.status === 'ready' && bodyRef.current !== null) bodyRef.current.scrollTop = viewState.scrollTop;
  }, [snapshot.status]);

  const archivedSet = useMemo(() => new Set(archivedSessionIds ?? []), [archivedSessionIds]);
  const pinnedSet = useMemo(() => new Set(pinnedSessionIds ?? []), [pinnedSessionIds]);
  const workspaceBySession = useMemo(() => {
    const map = new Map();
    for (const workspace of workspaceItems ?? []) {
      for (const sessionId of workspace.sessionIds ?? []) map.set(sessionId, workspace);
    }
    return map;
  }, [workspaceItems]);

  const sessions = useMemo(() => selectSessions(list), [list]);
  // Subagent rows never reach the panel, so their counts are derived from the
  // full list before `selectSessions` filters them out.
  const agents = useMemo(() => buildAgentCounts(list), [list]);

  const state = snapshot.state ?? emptyState();
  const tags = state.tags;
  const prefs = state.prefs;
  const groupBy = prefs.groupBy;
  const view = viewOf(prefs);
  const showArchived = prefs.archived;
  const collapsed = useMemo(() => new Set(prefs.collapsed), [prefs.collapsed]);

  const tagsOf = sessionId => tags[sessionId] ?? [];

  const rows = useMemo(() => buildRows({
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
    now,
  }), [sessions, archivedSet, pinnedSet, workspaceBySession, tags, showArchived, query, filterTag, statuses, agents, now]);

  const tagCounts = useMemo(() => buildTagCounts({
    sessions, tags, archived: archivedSet, showArchived, filterTag,
  }), [sessions, tags, archivedSet, showArchived, filterTag]);

  const searching = query.trim() !== '';

  const focus = useMemo(() => buildAttention(rows.rows), [rows]);

  const stream = useMemo(() => buildStream({
    rows: rows.rows, focus, groupBy, now, t, workspaceItems,
  }), [rows, focus, groupBy, now, t, workspaceItems]);

  const boardColumns = useMemo(
    () => (view === 'board' ? buildBoard({ rows: rows.rows, now, t }) : []),
    [rows, view, now, t],
  );

  const currentId = sessions.find(summary => (summary.retainedBy?.mainView ?? 0) > 0)?.id;
  const errorText = error => (error instanceof Error ? error.message : String(error));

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
      setTagNotice(result.dropped > 0 ? t('panel.tagLimit', { count: result.dropped }) : null);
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
      confirm: message => typeof window !== 'undefined'
        && typeof window.confirm === 'function'
        && window.confirm(message),
      t,
    });
    if (result.error !== undefined) {
      setActionError(errorText(result.error));
      return;
    }
    if (result.archived && wasCurrent) selectPanel();
  };

  const handlers = {
    onOpen: id => {
      try { openSession(id); } catch (error) { setActionError(errorText(error)); }
    },
    onEditTags: id => { if (!readOnly) setTagEditor(current => (current === id ? null : id)); },
    onPin: id => { void runAction(pinSession, id); },
    onUnpin: id => { void runAction(unpinSession, id); },
    onArchive: id => { void archiveOne(id); },
    onUnarchive: id => { void runAction(unarchiveSession, id); },
  };

  const onSearchKeyDown = (event) => {
    if (event.key === 'Escape') {
      viewState.query = '';
      setQuery('');
      setActiveResultId(null);
      return;
    }
    if (rows.rows.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const index = rows.rows.findIndex(row => row.id === activeResultId);
      const nextIndex = index === -1
        ? (delta === 1 ? 0 : rows.rows.length - 1)
        : (index + delta + rows.rows.length) % rows.rows.length;
      setActiveResultId(rows.rows[nextIndex].id);
      return;
    }
    if (event.key === 'Enter' && activeResultId !== null) {
      event.preventDefault();
      if (rows.rows.some(row => row.id === activeResultId)) handlers.onOpen(activeResultId);
    }
  };

  useEffect(() => {
    if (activeResultId === null || bodyRef.current === null) return;
    const element = bodyRef.current.querySelector(`[data-session-id="${CSS.escape(activeResultId)}"]`);
    element?.scrollIntoView({ block: 'nearest' });
  }, [activeResultId]);

  const renderTagEditor = (row) => (
    !readOnly && tagEditor === row.id ? (
      <TagEditor
        sessionId={row.id}
        tags={row.tags}
        t={t}
        onAdd={(id, tag) => mutateTags(id, { add: [tag] })}
        onRemove={(id, tag) => mutateTags(id, { remove: [tag] })}
        onClose={() => { setTagEditor(null); }}
      />
    ) : null
  );

  const renderBoardCard = (row, tone) => (
    <Fragment key={row.id}>
      <BoardCard row={row} t={t} tone={tone} onOpen={handlers.onOpen}
        onFilterTag={toggleFilterTag} filterTag={filterTag}
        onEditTags={handlers.onEditTags} readOnly={readOnly} />
      {renderTagEditor(row)}
    </Fragment>
  );

  // A Session can appear in more than one section (Tags view repeats a row
  // per tag); the editor must render once per render pass.
  const editorHosts = new Set();
  const renderRows = (rowList, highlightId = null, hidden = false) => rowList.map((row) => {
    const showEditor = !readOnly && !hidden && tagEditor === row.id && !editorHosts.has(row.id);
    if (showEditor) editorHosts.add(row.id);
    return (
      <Fragment key={row.id}>
        <SessionRow
          row={row}
          t={t}
          current={row.id === currentId}
          highlight={row.id === highlightId}
          handlers={handlers}
          onFilterTag={toggleFilterTag}
          filterTag={filterTag}
          readOnly={readOnly}
        />
        {showEditor && renderTagEditor(row)}
      </Fragment>
    );
  });

  const selectedTagLabel = filterTag === null
    ? ''
    : (tagCounts.find(([key]) => key === filterTag)?.[1].label ?? filterTag);
  const emptyMessage = filterTag !== null
    ? t('panel.noTagMatch', { tag: selectedTagLabel })
    : t('panel.empty');
  const showEmpty = !searching && rows.rows.length === 0 && rows.archivedHidden === 0 && snapshot.status === 'ready';

  if (snapshot.status !== 'ready') {
    return (
      <div className="so-page">
        <div className="so-empty">{t('panel.loading')}</div>
      </div>
    );
  }

  return (
    <div className="so-page">
      <header className="so-head">
        <div className="so-headRow">
          <h1 className="so-title">{t('panel.title')}</h1>
          <span className="so-count">{t('panel.count', { count: rows.rows.length })}</span>
          {rows.archivedHidden > 0 && <span className="so-count">· {t('panel.hiddenArchived', { count: rows.archivedHidden })}</span>}
          <span className="so-spacer" />
          <div className="so-searchWrap">
            <svg className="so-searchIcon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
              <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              className="so-search"
              type="search"
              value={query}
              placeholder={t('panel.searchPlaceholder')}
              aria-label={t('panel.searchPlaceholder')}
              onChange={(event) => {
                viewState.query = event.target.value;
                setQuery(event.target.value);
                setActiveResultId(null);
              }}
              onKeyDown={onSearchKeyDown}
            />
          </div>
          <label className="so-check">
            <input type="checkbox" checked={showArchived}
              onChange={(event) => { updatePrefs({ archived: event.target.checked }); }} />
            {t('panel.showArchived')}
          </label>
        </div>
        <div className="so-viewRow">
          <div className="so-segment" role="group" aria-label={t('panel.view')}>
            {VIEW_OPTIONS.map((option) => {
              const active = option.kind === 'board'
                ? view === 'board'
                : view === 'list' && groupBy === option.groupBy;
              return (
                <button key={option.kind === 'board' ? 'board' : option.groupBy} type="button"
                  className={`so-segmentButton${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    updatePrefs(option.kind === 'board'
                      ? { view: option.kind }
                      : { view: option.kind, groupBy: option.groupBy });
                  }}>
                  {t(option.labelKey)}
                </button>
              );
            })}
          </div>
          {tagCounts.length === 0
            ? <span className="so-hint">{t(readOnly ? 'panel.tipTagsReadOnly' : 'panel.tipTagsShort')}</span>
            : (
              <div className="so-tagFilter">
                <span className="so-filterLabel">{t('panel.tags')}</span>
                <div className="so-tagScroll">
                  {tagCounts.map(([key, entry]) => (
                    <TagChip
                      key={key}
                      tag={entry.label}
                      active={filterTag === key}
                      t={t}
                      onClick={() => { toggleFilterTag(key); }}
                    />
                  ))}
                </div>
                {filterTag !== null && (
                  <button type="button" className="so-mini" onClick={clearFilters}>{t('panel.clearFilters')}</button>
                )}
              </div>
            )}
        </div>
        {snapshot.loadError !== null && (
          <p className="so-notice muted">
            {t('panel.loadFailed')}{' '}
            <button type="button" className="so-mini" onClick={() => { void store.load(); }}>{t('panel.retry')}</button>
          </p>
        )}
        {snapshot.error !== null && (
          <p className="so-notice">
            {t('panel.saveFailed', { message: snapshot.error })}{' '}
            <button type="button" className="so-mini" onClick={() => { void store.flushPrefs(); }}>{t('panel.retry')}</button>
          </p>
        )}
        {tagNotice !== null && <p className="so-notice muted">{tagNotice}</p>}
        {actionError !== null && <p className="so-notice">{t('panel.actionFailed', { message: actionError })}</p>}
      </header>
      {view === 'board' && !searching ? (
        <div className="so-board">
          {showEmpty
            ? <div className="so-empty">{emptyMessage}</div>
            : boardColumns.map(column => (
            <section className="so-column" key={column.key}>
              <div className="so-columnHead">
                {column.tone !== undefined && <span className={`so-toneDot ${column.tone}`} aria-hidden="true" />}
                <span className="so-columnTitle">{column.title}</span>
                <span className="so-columnCount">{column.rows.length}</span>
              </div>
              <div className="so-columnBody">
                {column.summary
                  ? (
                    <>
                      {(column.pinned ?? []).map(row => renderBoardCard(row, column.tone))}
                      {column.rest > 0 && (
                        <div className="so-summaryCard">
                          <span>{t('panel.earlierSummary', { count: column.rest })}</span>
                          <button type="button" className="so-mini"
                            onClick={() => { updatePrefs({ view: 'list', groupBy: TIMELINE_GROUP }); }}>
                            {t('panel.openTimeline')}
                          </button>
                        </div>
                      )}
                      {column.rows.length === 0 && <p className="so-columnEmpty">{t('panel.nothing')}</p>}
                    </>
                  )
                  : column.rows.length === 0
                    ? <p className="so-columnEmpty">{t('panel.nothing')}</p>
                    : column.rows.map(row => renderBoardCard(row, column.tone))}
              </div>
            </section>
          ))}
        </div>
      ) : (
      <div className="so-body" ref={bodyRef}
        onScroll={(event) => { viewState.scrollTop = event.currentTarget.scrollTop; }}>
        {searching && rows.rows.length > 0 && (
          <Section
            section={{ key: 'results', title: t('panel.results'), path: '', count: rows.rows.length }}
            t={t}
            collapsed={false}
            onToggle={() => {}}
            isStatic
          >
            <div className="so-rows">{renderRows(rows.rows, activeResultId)}</div>
          </Section>
        )}
        {!searching && (
          <>
            {[
              { key: 'needs', title: t('panel.needs'), rows: focus.needs, tone: 'warn' },
              { key: 'active', title: t('panel.active'), rows: focus.active, tone: 'ok' },
              { key: 'pinned', title: t('panel.pinned'), rows: focus.pinned, tone: 'brand' },
            ].filter(entry => entry.rows.length > 0).map(entry => (
              <Section
                key={entry.key}
                section={{ key: entry.key, title: entry.title, path: '', count: entry.rows.length }}
                t={t}
                collapsed={collapsed.has(entry.key)}
                onToggle={() => { toggleSection(entry.key); }}
                tone={entry.tone}
                virtual
              >
                <div className="so-rows">{renderRows(entry.rows, null, collapsed.has(entry.key))}</div>
              </Section>
            ))}
            {stream.map(section => (
              <Section
                key={section.key}
                section={section}
                t={t}
                collapsed={collapsed.has(section.key)}
                onToggle={() => { toggleSection(section.key); }}
              >
                <div className="so-rows">{renderRows(section.rows, null, collapsed.has(section.key))}</div>
              </Section>
            ))}
          </>
        )}
        {showEmpty && <div className="so-empty">{emptyMessage}</div>}
        {!showEmpty && searching && rows.rows.length === 0 && <div className="so-empty">{t('panel.noMatch')}</div>}
      </div>
      )}
    </div>
  );
}

/**
 * Mount the Sessions panel and its sidebar launcher.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-session-organizer: dictionaries');

  /** Load tags on first use; `load` leaves `idle` synchronously, so this is idempotent. */
  const ensureLoaded = () => {
    if (store.getSnapshot().status === 'idle') void store.load();
  };

  // Session panel "Tags" activity: the Session's tags as settled items. The
  // item list is cached per tag-array identity so an unrelated store
  // notification does not hand the panel a new array.
  ctx.inject(['sessionPanelActivities'], (scope) => {
    scope.effect(() => scope.sessionPanelActivities.register({
      id: 'session-organizer-tags',
      // After subagents (200), sidechat (220), and shared tasks (250).
      order: 260,
      title: () => t('panel.tags'),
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
          subscribe: (listener) => store.subscribe(listener),
        };
      },
    }), 'dsh-session-organizer: session panel tags');
  });

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => ({
      openSession: sessionId => { ctx.uiWorkspace.openSession(sessionId); },
      pinSession: sessionId => ctx.uiWorkspace.pinSession(sessionId),
      unpinSession: sessionId => ctx.uiWorkspace.unpinSession(sessionId),
      archiveSession: (sessionId, options) => ctx.uiWorkspace.archiveSession(sessionId, options),
      unarchiveSession: sessionId => ctx.uiWorkspace.unarchiveSession(sessionId),
      selectPanel: () => { ctx.layout.selectPanel(PANEL_ID); },
    }),
  }, SessionsPanel));

  const openPanel = () => { ctx.layout.selectPanel(PANEL_ID); };
  /** True while the board is the selected central panel. */
  const boardSelected = () => {
    try {
      return ctx.layout?.panelInfo?.getSnapshot?.()?.activePanelId === PANEL_ID;
    } catch {
      return false;
    }
  };
  // `selectPanel(null)` returns to the Conversation, so the same key that opens
  // the board also leaves it.
  const togglePanel = () => {
    if (boardSelected()) ctx.layout.selectPanel(null);
    else openPanel();
  };
  ctx.effect(() => {
    try {
      if (typeof ctx.shortcuts?.register !== 'function') return () => {};
      const dispose = ctx.shortcuts.register({
        id: 'session-organizer.open',
        label: () => t('shortcut.open'),
        aliases: ['all sessions', 'sessions', 'open sessions'],
        defaults: {
          'desktop:macos': { code: 'Period', modifiers: ['primary'] },
          'desktop:windows': { code: 'Period', modifiers: ['primary'] },
          'desktop:linux': { code: 'Period', modifiers: ['primary'] },
        },
        regions: ['page', 'editable'],
        modals: [],
        resolve: () => ({ status: 'handled', run: togglePanel }),
      });
      return typeof dispose === 'function' ? dispose : () => {};
    } catch (error) {
      // A reserved or duplicate binding must not take the panel down.
      ctx.logger?.warn?.(`dsh-session-organizer: cannot register the open shortcut: ${error instanceof Error ? error.message : String(error)}`);
      return () => {};
    }
  }, 'dsh-session-organizer: open shortcut');

  // The Web shell rejects primary+Period in the shortcut registry, so the
  // panel also answers the physical combination directly.
  ctx.effect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== '.') return;
      event.preventDefault();
      togglePanel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener('keydown', onKeyDown); };
  }, 'dsh-session-organizer: open shortcut fallback');

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 20,
    label: () => t('panel.label'),
    locale: NS,
  }, PanelIcon));

  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing',
    id: PANEL_ID,
    order: 20,
    locale: NS,
  }, PanelTrailing));
}
