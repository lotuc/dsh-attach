import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * Render smoke tests for the built Client bundle.
 *
 * They evaluate `client.js` as the browser would, apply the plugin on a fake
 * context, and walk the panel with non-empty Sessions. That executes the
 * board/list derivations and the row, card, tag and section components, so a
 * helper that went missing during a refactor fails here instead of in the UI.
 *
 * Run `npm run build` first; `client.js` is the committed artifact.
 */
const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

const noop = () => {};
const Fragment = Symbol('Fragment');

function loadPanel(snapshot, { initialState = {}, activePanelId = null } = {}) {
  let captured;
  const listeners = new Map();
  const fakeWindow = {
    __ModuleLoader__: { load(options) { captured = options; } },
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type) { listeners.delete(type); },
  };
  new Function('window', code)(fakeWindow);
  assert.ok(captured !== undefined, 'the bundle did not register a module');

  let hookIndex = 0;
  const reactStub = {
    Fragment,
    useState(initial) {
      const index = hookIndex;
      hookIndex += 1;
      if (Object.hasOwn(initialState, index)) return [initialState[index], noop];
      return [typeof initial === 'function' ? initial() : initial, noop];
    },
    useEffect: noop,
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
    useSyncExternalStore: () => snapshot,
  };
  const jsx = (type, props) => ({ type, props });
  const jsxStub = { jsx, jsxs: jsx, Fragment };
  const exported = captured.factory(name => {
    if (name === 'react') return reactStub;
    if (name === 'react/jsx-runtime') return jsxStub;
    throw new Error(`unexpected require ${name}`);
  });

  const registrations = [];
  const activities = [];
  /** Panel id currently selected in the fake layout store. */
  const layoutState = { activePanelId };
  const panelSelections = [];
  let registeredShortcut;
  const ctx = {
    locale: { bind: () => key => key, register: () => () => {} },
    shortcuts: {
      register(options) {
        registeredShortcut = options;
        return () => {};
      },
    },
    effect: fn => { fn(); },
    inject: (_services, callback) => {
      callback({
        effect: fn => { fn(); },
        sessionPanelActivities: {
          register(activity) { activities.push(activity); return () => {}; },
        },
      });
    },
    slots: {
      inject: (_name, callback) => { callback(); },
      register: (options, component) => { registrations.push({ options, component }); },
    },
    uiWorkspace: {
      openSession() {},
      pinSession: async () => {},
      unpinSession: async () => {},
      archiveSession: async () => {},
      unarchiveSession: async () => {},
    },
    layout: {
      panelInfo: { getSnapshot: () => layoutState },
      selectPanel(panelId) {
        panelSelections.push(panelId);
        layoutState.activePanelId = panelId;
      },
    },
  };
  exported.apply(ctx);

  const main = registrations.find(entry => entry.options.name === 'main');
  assert.ok(main !== undefined, 'no main panel registration');
  assert.equal(typeof main.component, 'function');
  return {
    component: main.component,
    activities,
    registrations,
    listeners,
    layoutState,
    panelSelections,
    get shortcut() { return registeredShortcut; },
  };
}

function walk(node, onNode) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, onNode);
    return;
  }
  onNode(node);
  if (typeof node.type === 'function') {
    walk(node.type(node.props ?? {}), onNode);
    return;
  }
  walk(node.props?.children, onNode);
}

function renderPanel(snapshot, { list, statuses, workspaces }, options = {}) {
  const Panel = loadPanel(snapshot, options).component;
  const props = {
    t: key => key,
    useSessions: selector => selector(list),
    useSessionStatus: selector => selector(statuses),
    useWorkspaces: selector => selector(workspaces),
    openSession() {},
    pinSession: async () => {},
    unpinSession: async () => {},
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    selectPanel() {},
  };
  const classes = new Set();
  const disabled = [];
  const controls = [];
  let tagEditors = 0;
  let nodes = 0;
  walk(Panel(props), (node) => {
    nodes += 1;
    if (typeof node.props?.className === 'string') {
      classes.add(node.props.className);
      if (node.props.className.split(/\s+/).includes('so-tagEditor')) tagEditors += 1;
    }
    if (node.props?.disabled === true) disabled.push(node);
    if (node.props && (node.props.type === 'checkbox'
      || node.props['aria-expanded'] !== undefined
      || node.props['aria-pressed'] !== undefined
      || node.props.children === 'panel.openTimeline'
      || node.props['aria-label'] === 'panel.readOnly'
      || node.props['aria-label'] === 'panel.tag')) {
      controls.push(node);
    }
  });
  return { nodes, classes, disabled, controls, tagEditors };
}

const NOW = Date.now();
const DAY = 86_400_000;

function fixture({ tags = {}, archived = [], pinned = [], extraOld = false, subagents = [] } = {}) {
  const summary = {
    id: 'session-1',
    title: 'A named session',
    displayTitle: 'A named session',
    cwd: '/work/alpha',
    updatedAt: NOW,
    blank: false,
    retainedBy: { mainView: 1 },
  };
  const ids = ['session-1'];
  const byId = { 'session-1': summary };
  const statuses = new Map([['session-1', { running: false, completionUnread: false }]]);
  if (extraOld) {
    const old = { ...summary, id: 'session-2', title: 'An older session', updatedAt: NOW - 10 * DAY };
    ids.push('session-2');
    byId['session-2'] = old;
    statuses.set('session-2', { running: false, completionUnread: false });
  }
  for (const subagent of subagents) {
    const row = {
      ...summary,
      id: subagent.id,
      title: `A ${subagent.id}`,
      displayTitle: `A ${subagent.id}`,
      origin: 'subagent',
      parentId: subagent.parentId,
      running: subagent.running === true,
      retainedBy: undefined,
    };
    ids.push(row.id);
    byId[row.id] = row;
    statuses.set(row.id, { running: false, completionUnread: false });
  }
  return {
    list: { ids, byId },
    statuses,
    workspaces: { archivedSessionIds: archived, pinnedSessionIds: pinned, items: [] },
    tags,
  };
}

const ready = (overrides = {}) => ({
  status: 'ready',
  state: null,
  error: null,
  loadError: null,
  writable: true,
  ...overrides,
});

const hasClass = (classes, name) => [...classes]
  .some(value => value.split(/\s+/).includes(name));

test('the board renders one Session as a card', () => {
  const data = fixture();
  const { nodes, classes } = renderPanel(ready(), data);
  assert.ok(nodes > 5, `the panel rendered only ${nodes} nodes`);
  assert.ok(hasClass(classes, 'so-board'));
  assert.ok(hasClass(classes, 'so-card'));
  const { controls } = renderPanel(ready(), data);
  assert.ok(controls.some(node => node.props?.['aria-label'] === 'panel.tag'), 'board card offers tag editing');
});

test('the organizer registers a Tags session-panel activity', () => {
  const { activities } = loadPanel(ready());
  const tags = activities.find(activity => activity.id === 'session-organizer-tags');
  assert.ok(tags !== undefined, 'no Tags activity registration');
  assert.equal(tags.order, 260);
  assert.equal(tags.title(), 'panel.tags');
  assert.equal(typeof tags.observe, 'function');
});

test('the organizer registers sidebar trailing content for its panel id', () => {
  const { registrations } = loadPanel(ready());
  const trailing = registrations.find(entry => entry.options.name === 'sidebar.panellist.trailing');
  assert.ok(trailing !== undefined, 'no trailing slot registration');
  assert.equal(trailing.options.id, 'session-organizer');
  assert.equal(trailing.options.order, 20);
  assert.equal(trailing.options.locale, 'session-organizer');
});

test('the sidebar trailing badge counts tagged root Sessions only', () => {
  const data = fixture({
    tags: { 'session-1': ['Review'] },
    subagents: [{ id: 'sub-1', parentId: 'session-1', running: false }],
  });
  const snapshot = ready({
    state: {
      version: 2,
      tags: { 'session-1': ['Review'], 'sub-1': ['hidden'] },
      prefs: { archived: false, groupBy: 'tag', collapsed: [], view: 'list' },
      updatedAt: 1,
    },
  });
  const { registrations } = loadPanel(snapshot);
  const trailing = registrations.find(entry => entry.options.name === 'sidebar.panellist.trailing');
  const props = {
    wide: true,
    active: false,
    t: key => key,
    useSessions: selector => selector(data.list),
  };
  const badge = trailing.component(props);
  assert.equal(badge.type, 'span');
  assert.equal(badge.props.className, 'so-trailingTags');
  const [wideVisible, wideDescription] = badge.props.children;
  assert.equal(wideVisible.props.className, 'so-trailingCount');
  assert.equal(wideVisible.props['aria-hidden'], 'true');
  assert.equal(wideVisible.props.children, '#1');
  assert.equal(wideDescription.props.className, 'so-srOnly');
  assert.equal(wideDescription.props.children, 'panel.taggedCount');

  const narrow = trailing.component({ ...props, wide: false, active: true });
  assert.equal(narrow.props.className, 'so-trailingTags active');
  const [narrowVisible, narrowDescription] = narrow.props.children;
  assert.equal(narrowVisible.props.className, 'so-trailingDot');
  assert.equal(narrowVisible.props['aria-hidden'], 'true');
  assert.equal(narrowVisible.props.children, undefined, 'the rail shows a dot, not a number');
  assert.equal(narrowDescription.props.className, 'so-srOnly');
  assert.equal(narrowDescription.props.children, 'panel.taggedCount');
});

test('the wide badge clamps large tagged counts and the rail stays a dot', () => {
  const list = { ids: [], byId: {} };
  const tags = {};
  for (let index = 0; index < 120; index += 1) {
    const id = `session-${index}`;
    list.ids.push(id);
    list.byId[id] = { id, title: id };
    tags[id] = ['Review'];
  }
  const snapshot = ready({
    state: {
      version: 2,
      tags,
      prefs: { archived: false, groupBy: 'tag', collapsed: [], view: 'list' },
      updatedAt: 1,
    },
  });
  const { registrations } = loadPanel(snapshot);
  const trailing = registrations.find(entry => entry.options.name === 'sidebar.panellist.trailing');
  const props = {
    active: false,
    t: key => key,
    useSessions: selector => selector(list),
  };
  const wide = trailing.component({ ...props, wide: true });
  assert.equal(wide.props.children[0].props.children, '#99+');
  assert.equal(wide.props.children[1].props.children, 'panel.taggedCount');
  const narrow = trailing.component({ ...props, wide: false });
  assert.equal(narrow.props.children[0].props.className, 'so-trailingDot');
  assert.equal(narrow.props.children[0].props.children, undefined);
});

test('the sidebar panel icon defaults to a 16px square on the 16 grid', () => {
  const { registrations } = loadPanel(ready());
  const icon = registrations.find(entry => entry.options.name === 'sidebar.panellist');
  assert.ok(icon !== undefined, 'no sidebar panellist registration');
  const svg = icon.component({});
  assert.equal(svg.type, 'svg');
  assert.equal(svg.props.width, 16);
  assert.equal(svg.props.height, 16);
  assert.equal(svg.props.viewBox, '0 0 16 16');
  assert.equal(svg.props['aria-hidden'], 'true');
});

test('the sidebar trailing badge renders nothing without tagged Sessions', () => {
  const { registrations } = loadPanel(ready());
  const trailing = registrations.find(entry => entry.options.name === 'sidebar.panellist.trailing');
  const badge = trailing.component({
    wide: true,
    active: false,
    t: key => key,
    useSessions: selector => selector(fixture().list),
  });
  assert.equal(badge, null);
});

test('a read-only document blocks tag editing but keeps browsing', () => {
  const data = fixture();
  const snapshot = ready({
    writable: false,
    state: {
      version: 2,
      tags: {},
      prefs: { archived: false, groupBy: 'tag', collapsed: [], view: 'list' },
      updatedAt: 1,
    },
  });
  const list = renderPanel(snapshot, data);
  const tagButton = list.controls.find(node => node.props?.['aria-label'] === 'panel.readOnly');
  assert.equal(tagButton?.props?.disabled, true, 'tag editing stays blocked');
  const checkbox = list.controls.find(node => node.props?.type === 'checkbox');
  assert.notEqual(checkbox?.props?.disabled, true, 'Show archived stays usable');
  const chevron = list.controls.find(node => node.props?.['aria-expanded'] !== undefined);
  assert.notEqual(chevron?.props?.disabled, true, 'sections stay collapsible');
  const viewButtons = list.controls.filter(node => node.props?.['aria-pressed'] !== undefined);
  assert.ok(viewButtons.length > 0);
  assert.ok(viewButtons.every(node => node.props?.disabled !== true), 'views stay switchable');

  const board = renderPanel(ready({ writable: false }), fixture({ extraOld: true }));
  const timeline = board.controls.find(node => node.props?.children === 'panel.openTimeline');
  assert.notEqual(timeline?.props?.disabled, true, 'Open timeline stays usable');
  const boardTag = board.controls.find(node => node.props?.['aria-label'] === 'panel.readOnly');
  assert.equal(boardTag?.props?.disabled, true, 'board tag editing stays blocked');
});

test('a multi-tag Session renders exactly one tag editor in Tags view', () => {
  const data = fixture({ tags: { 'session-1': ['a', 'b'] } });
  const snapshot = ready({
    state: {
      version: 2,
      tags: { 'session-1': ['a', 'b'] },
      prefs: { archived: false, groupBy: 'tag', collapsed: [], view: 'list' },
      updatedAt: 1,
    },
  });
  const { tagEditors } = renderPanel(snapshot, data, { initialState: { 2: 'session-1' } });
  assert.equal(tagEditors, 1);
});

test('a collapsed section cannot claim the tag editor', () => {
  const data = fixture({ tags: { 'session-1': ['a', 'b'] } });
  const snapshot = ready({
    state: {
      version: 2,
      tags: { 'session-1': ['a', 'b'] },
      prefs: { archived: false, groupBy: 'tag', collapsed: ['tag:a'], view: 'list' },
      updatedAt: 1,
    },
  });
  const { tagEditors } = renderPanel(snapshot, data, { initialState: { 2: 'session-1' } });
  assert.equal(tagEditors, 1);
});

test('the tag-limit notice renders', () => {
  const { classes } = renderPanel(ready(), fixture(), {
    initialState: { 6: 'Tag limit reached; 1 tag was not added.' },
  });
  assert.ok(hasClass(classes, 'so-notice'));
  assert.ok(hasClass(classes, 'muted'));
});

test('the list view renders a tagged, agent-running row', () => {
  const data = fixture({
    tags: { 'session-1': ['Review'] },
    subagents: [
      { id: 'sub-1', parentId: 'session-1', running: true },
      { id: 'sub-2', parentId: 'sub-1', running: false },
    ],
  });
  const snapshot = ready({
    state: {
      version: 2,
      tags: { 'session-1': ['Review'] },
      prefs: { archived: false, groupBy: 'tag', collapsed: [], view: 'list' },
      updatedAt: 1,
    },
  });
  const { classes } = renderPanel(snapshot, data);
  assert.ok(hasClass(classes, 'so-row'));
  assert.ok(hasClass(classes, 'so-tag'));
  assert.ok([...classes].some(value => value.split(/\s+/).includes('so-agentBadge') && value.includes('on')));
});

const primaryPeriod = {
  key: '.', code: 'Period', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
  repeat: false, defaultPrevented: false, prevented: false,
  preventDefault() { this.prevented = true; },
};

test('Cmd/Ctrl+. opens the board when the Conversation is showing, then leaves it', () => {
  const { listeners, layoutState, panelSelections } = loadPanel(ready(), { activePanelId: null });
  const onKeyDown = listeners.get('keydown');
  assert.equal(typeof onKeyDown, 'function');

  const openEvent = { ...primaryPeriod };
  onKeyDown(openEvent);
  assert.equal(openEvent.prevented, true, 'the shortcut must not reach the Web shell');
  assert.deepEqual(panelSelections, ['session-organizer'], 'the first press selects the board');

  const leaveEvent = { ...primaryPeriod };
  onKeyDown(leaveEvent);
  assert.equal(leaveEvent.prevented, true);
  assert.deepEqual(panelSelections, ['session-organizer', null], 'the second press returns to the Conversation');
  assert.equal(layoutState.activePanelId, null);
});

test('Ctrl+. leaves the board on Windows and Linux style keyboards', () => {
  const { listeners, panelSelections } = loadPanel(ready(), { activePanelId: 'session-organizer' });
  const leaveEvent = { ...primaryPeriod, metaKey: false, ctrlKey: true };
  listeners.get('keydown')(leaveEvent);
  assert.equal(leaveEvent.prevented, true);
  assert.deepEqual(panelSelections, [null]);
});

test('the shortcut registry action toggles instead of only opening', () => {
  const { shortcut, panelSelections } = loadPanel(ready(), { activePanelId: 'session-organizer' });
  assert.ok(shortcut !== undefined, 'the shortcut was not registered');
  const result = shortcut.resolve();
  assert.equal(result.status, 'handled');
  result.run();
  assert.deepEqual(panelSelections, [null], 'the registry action leaves the board too');
});

test('other Ctrl/Cmd chords and repeats do not toggle the board', () => {
  const { listeners, panelSelections } = loadPanel(ready(), { activePanelId: null });
  const onKeyDown = listeners.get('keydown');
  for (const event of [
    { ...primaryPeriod, altKey: true },
    { ...primaryPeriod, shiftKey: true },
    { ...primaryPeriod, repeat: true },
    { ...primaryPeriod, defaultPrevented: true },
    { ...primaryPeriod, key: ',' },
    { ...primaryPeriod, metaKey: false, ctrlKey: false },
  ]) {
    onKeyDown(event);
    assert.equal(event.prevented, false);
  }
  assert.deepEqual(panelSelections, []);
});
