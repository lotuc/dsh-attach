# session-organizer design

The panel is a **view** over DSH sessions plus one small document it owns
(tags and view preferences). It does not change DSH semantics: sessions,
workspaces, titles, pin/archive state and the session log remain DSH's, and
the panel only reads them through public client services.

## Entities

| Entity | Owner | Use |
| --- | --- | --- |
| Session | DSH | Row/card identity, title, folder, status, update time |
| Tag | this plugin | User/caller dimension: filter, group, board badges |
| Workspace | DSH (read-only) | Attribute shown as a hint and used by the Workspace view |

There is deliberately **no project or group entity**. Grouping is derived
from tags and attributes; the version-1 `groups`/`assignments` fields are
dropped on migration. A workspace is an attribute of a session, not a
container the plugin creates, renames or joins.

Subagent sessions are not listed. A fork may keep a parent id while remaining
an ordinary Session; only `origin === 'subagent'` marks a subagent. Their
running counts are derived in the Client from the session list, so a root whose
own turn ended but whose subagents still run appears as **Active**.

## The document

`$DSH_HOME/session-organizer/state.json` (default `~/.dsh/...`):

```json
{
  "version": 2,
  "tags": { "session-…": ["multica", "review"] },
  "prefs": {
    "archived": false,
    "groupBy": "day",
    "collapsed": ["day:earlier"],
    "view": "board"
  },
  "updatedAt": 0
}
```

Rules live in [`src/shared/document.js`](src/shared/document.js) — the only
definition the Host and the Client share:

- A tag is trimmed, loses leading `#`, has whitespace runs replaced by `-`,
  and is capped at 32 characters.
- A session keeps at most 12 tags; adding is case-insensitive deduplicated.
  `planTagOperation` is the only place that computes the next list and how
  many distinct additions the cap dropped; normalization reuses it through a
  private helper.
- `groupBy` is one of `day`, `tag`, `workspace`, `none`; `view` is `board`
  or `list`; `archived` is a boolean; `collapsed` is a bounded list of
  section keys.
- A version-1 document is coerced to version 2: groups and assignments are
  dropped, fold keys reset, and an absent view defaults to `board` (a stored
  `list` survives).

Writes are atomic (`writeFile` to a sibling, then `rename`) and serialized
within one Host process so two concurrent tag operations cannot drop one
another. An unreadable JSON file, a non-object value or an unknown future version is
renamed to `state.json.bad-<timestamp>` before a fresh document is used, so a
bad file is never silently overwritten. The Host owns the file; the
Client never computes a document to write, except for the debounced prefs
snapshot it already holds.

## Modules

| Module | Responsibility | Interface / invariants |
| --- | --- | --- |
| [`index.js`](index.js) | Host: HTTP routes, document persistence, `sessionOrganizerTags` service | Three routes, one service; owns the document |
| [`src/shared/document.js`](src/shared/document.js) | Tag/prefs/state rules and migration | Pure; no Node or React imports; used by both halves |
| [`src/shared/routes.js`](src/shared/routes.js) | Route paths shared by the Host and the store | Three path constants; no behavior |
| [`src/shared/session.js`](src/shared/session.js) | DSH row predicates | `isSubagentSession` shared by the Client counter and the panel filter; grouping reads `workspaceId` directly |
| [`src/client/store.js`](src/client/store.js) | Fetch transport and document cache | `subscribe/getSnapshot/load/savePrefs/flushPrefs/refreshTags/changeTags`; a failed load stops persistence (changeTags refuses; view prefs may change locally; a 200 without a state object is a failure), a legacy load schedules one prefs write, prefs are debounced last-write-wins, tag reads/writes share one queue, `changeTags` returns `{ tags, dropped }`, tag refresh never clobbers prefs |
| [`src/client/derive.js`](src/client/derive.js) | Filtering, attention lenses, subagent counts, tag activity/trailing items, list sections, board columns | Pure; takes sessions/tags/filters/time/`t`; no React or fetch |
| [`src/client/session-actions.js`](src/client/session-actions.js) | Archive confirmation adapter | Owns the active-work refusal, confirmation and stopActivity retry; `confirm`/`t` injected |
| [`src/client/index.jsx`](src/client/index.jsx) | Slot registration, view state, rendering | No fetch and no document rules; writes go through the store, DSH actions arrive as props |
| [`scripts/build-client.mjs`](scripts/build-client.mjs) | Bundle the Client half | Only `react` and `react/jsx-runtime` stay external |

The store snapshot is the panel's only asynchronous input:

```js
{
  status: 'idle' | 'loading' | 'ready',
  state: null | { version: 2, tags, prefs, updatedAt },
  error: string | null,        // last preference-write failure
  loadError: 'unreachable' | null,
  writable: boolean,           // false until a load succeeds
  agents: { [sessionId]: { total, running } },
}
```

`derive.buildRows` turns sessions into rows; `buildAttention` splits
needs/active/pinned; `buildStream` produces the list sections;
`buildBoard` produces the four state columns. All take `now` so tests can
pin the day boundaries.

## Transport

All routes are under `/session-organizer` and declare `auth: 'required'`;
WebServer is the authentication gate, and the plugin does not inspect
connection credentials itself. The paths live in
[`src/shared/routes.js`](src/shared/routes.js); the Host and the store import
the same constants.

| Route | Method | Body | Response |
| --- | --- | --- | --- |
| `/state` | GET | — | `{ state, migrated }` |
| `/prefs` | PUT | `{ prefs }` | `{ state }` |
| `/tags` | POST | `{ sessionId, add? , remove? , set? }` | `{ sessionId, tags, dropped }` |

Subagent counts are derived in the Client (`buildAgentCounts`) from the
`useSessions` list: the panel walks `parentId` links to the first non-subagent
ancestor and counts `origin === 'subagent'` rows, so no Host route is involved.

`dropped` counts additions refused by the 12-tag cap; the panel shows a limit
notice when it is non-zero. A `PUT /prefs` merges the supplied fields into the
current preferences; omitted fields keep their stored value. The Store treats
`/tags`' response as authoritative for that session. While writable, `/state`
refreshes replace tags only, so they cannot overwrite a preference edit in
flight; a refresh after a failed load also restores write access and keeps
local view prefs, then persists them.

## View model

The switcher is generated from `VIEW_OPTIONS` in `src/shared/document.js`
(the board plus one entry per `GROUP_OPTIONS`); `viewOf(prefs)` is the only
board/list fallback.

- **Filter**: one tag at a time, matched case-insensitively. Clicking the
  selected chip (in the tag bar or on a card/row) clears it. A single tag
  keeps the result predictable; multi-tag AND is intentionally not offered.
- **Search**: matches title, folder, workspace title/path and tags; shows a
  flat result list.
- **Attention**: **Needs you** (pending interaction), **Active** (own turn
  running *or* running subagents), **Pinned** (not repeated above). These
  rows are removed from the stream below.
- **Board** (default): Needs you / Active / Today / Earlier. Earlier shows
  only pinned rows; the remainder is a count with **Open timeline**.
- **List**: Timeline (day buckets), Tags (multi-tag rows repeat), Workspace
  (workspace order, then No workspace), Flat (one list).

## Caller contract

`dsh-attach --exec --tag` sends tag names through the attach bridge's
`session.tags` method; the dsh-attach Host forwards the addition to the
`sessionOrganizerTags` service. The organizer Host is the single authority
for normalization and limits. The HTTP `/tags` route above is for
authenticated page clients and other HTTP callers. A caller may also inject
the Host service:

```js
const tags = ctx.get('sessionOrganizerTags')
const { tags: next, dropped } = await tags.change(sessionId, { add: ['multica'] })
// change() applies remove+add together and a present set (even []) replaces/clears
```

Sessions launched by Multica get `multica` from the adapter by default; this
is the only automatic tag.

## Testing

`npm test` in this directory runs `node --test test/*.test.js`:

- `document.test.js` — normalization, caps, prefs defaults, migration.
- `store.test.js` — non-persistable after a failed load (tag writes refuse; view prefs stay local), legacy repair, debounce,
  tag responses, refresh isolation, agent counts, retry.
- `derive.test.js` — filters, attention ordering, board partition, groupings.
- `agents.test.js` — nested parent resolution, cache expiry and 503 failures.
- `session.test.js` — subagent-row predicate.
- `session-actions.test.js` — archive refusal, confirmation and the stopActivity retry.
- `host-routes.test.js` — state/prefs/tags/service round-trip, malformed JSON,
  version-1 normalization, a dropped 13th tag, corrupt-file backup, and
  agents 200/503 over the HTTP routes.
- `panel-smoke.test.js` — evaluates the built bundle, applies it on a fake
  context, and renders a board card, a tagged agent-running row, and the
  read-only controls.

The smoke test reads the committed [`client.js`](client.js); run
`npm run build` after changing the Client source before `npm test`.
`pnpm check:client` builds to a temporary file and compares it with the
committed bundle, so CI catches a stale artifact.
`pnpm test` at the repository root runs the plugin tests as part of the main
suite; `npm test` here runs only the plugin.

## Changing the panel

- **Add a grouping/view**: add the option to `GROUP_OPTIONS`/`VIEW_OPTIONS`
  and prefs normalization in `document.js`, the derivation in `derive.js` with
  tests, then the render branch in `index.jsx`; keep `viewOf` the only default.
- **Add or change a tag rule**: edit `document.js` only; both halves follow.
- **Add a route**: add it in `index.js` and the corresponding method in
  `store.js`; document the response in this file.
- **Change the board**: `buildBoard` plus its tests, then the small render
  branch; keep `Earlier` summarized rather than listing everything.

## Review checklist

Before committing a change, answer these:

- Did a tag, prefs or state rule change? It belongs only in
  `src/shared/document.js`, with a test.
- Did a fetch, cache or document write change? It belongs only in
  `src/client/store.js`; respect `writable` and keep the snapshot contract.
- Did filtering, attention, sections or columns change? Update `derive.js`
  and its tests; keep `index.jsx` as composition.
- Did a view or grouping change? Update `GROUP_OPTIONS`/`VIEW_OPTIONS` in
  `document.js` and the render branch; keep `viewOf` the only fallback.
- Did a route change? Update `index.js`, the store method, and the Transport
  table in this file.
- Did subagent counting change? It belongs in `src/client/derive.js`
  (`buildAgentCounts`), not `index.js`.
- Did the interface comments and this file move with the change?
- When the Client changed, did you run `npm run build` before `npm test` and
  `pnpm check:client` before pushing?
- Did the PR fill in the design-review answers from this checklist?

## Non-goals

No workspace writes, no subagent rows, no drag and drop, no stored
project/group entity, and no changes to DSH's session or workspace schemas.
