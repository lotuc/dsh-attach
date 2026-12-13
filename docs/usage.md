# Usage

## Layout

```text
header      connection · session · agents · cwd
transcript  messages, answers, reasoning, tools
peek        running subagents (max 2)
queue       pending messages
activity    turn/step, queue, goals, jobs
composer    prompt + floating completion
footer      keys, tokens/context, permission
```

## Command-line execution

`--exec` runs one prompt without a TUI. It creates a new Session by default,
prints the final assistant text to stdout, and exits with `0` on completion,
`1` on a failed turn or runtime error, `124` on timeout, `130` on `SIGINT`
interruption, `143` on `SIGTERM` termination, or `2` on invalid arguments or
prompt input. `SIGINT` and `SIGTERM` both send `session.cancel`; `SIGTERM`
reports `error.signal = "SIGTERM"` to programmatic runners.

```sh
dsh-attach --exec -p "fix the failing test"
dsh-attach --exec -s <session-id> -p "continue"
dsh-attach --exec -f prompt.md -o answer.md
printf 'summarize this repository' | dsh-attach --exec
```

- `--session <id>` reuses an idle Session; `--new` is implied otherwise.
- `--cwd` applies only to a new Session.
- `--exec-timeout <seconds>` cancels a stalled turn; default 1800, `0` waits forever.
- `-p/--prompt`, `-f/--prompt-file`, and stdin are prompt sources; `-p` and `-f`
  are mutually exclusive, and an empty prompt or file is rejected.
- The client prints `dsh-attach: session <id>` to stderr as soon as the Session
  opens. A timeout, interrupt, connection error, or failed turn therefore leaves
  a resumable id: use `-s <id>` to continue it.
- The runner is non-interactive. By default approvals are rejected and
  questions are cancelled, then reported in `interactions` and on stderr.
- `--approvals=host` delegates approvals/questions to the native DSH Web
  answerer instead; it requires that UI to be open and a Host approval mode
  other than `first-win`.
- `--approve` allows every approval for that exec run. It is a broad,
  dangerous grant; use it only for a task and repository you trust.
- `--approval-rules <file|@default>` applies scoped rules for that exec run.
  The file uses the same TOML/JSONC shape as the TUI's `auto-approve.toml`;
  `@default` reads the TUI policy (`DSH_ATTACH_AUTO_APPROVE`, or
  `$DSH_HOME/dsh-attach/auto-approve.toml`).

### Sandbox, permission, model, preset, and title

`--allow-dir <path>` (repeatable, `~` expanded) registers a runtime writable
root. With `--exec` and `--acp` it is applied after the Session opens and
before the prompt, and a failure is fatal: a Host without `sandbox.roots`, a
rejected directory (`invalid-root`), or an unregistered grant stops the run
before the prompt is sent. In the interactive TUI it applies to the first
Session this terminal opens, before any prompt, and is best-effort instead of
fatal: an unsupported Host or a bad path produces a note and the TUI keeps
running. Either way the roots appear in `/sandbox dirs`, survive a reconnect
on the same Session, and disappear when the Session detaches. They are not
inherited by a Session you switch to (or by a subagent); use
`/sandbox allow-dir` there.

`--permission <read-only|workspace-write|danger-full-access|auto>` applies
`/permission <value>` after opening the Session and before the prompt. A Host
without the command registry, or a command the Host does not run, fails exec
with a clear error instead of silently running under the old preset.
`danger-full-access` is a broad grant; pass it only for a task and repository
you trust.

`--model <provider/model>` splits at the first slash, so model ids that contain
a slash keep their full name, and calls `session.selectModelOnly` before the
prompt. It changes only this Session; the default model for new Sessions is
unchanged. In the TUI, `/model` has the same session-only behavior; use
`/model default` (or `Tab` in the model picker) to set the default without
changing the current session. `/status` shows both selections.

`--preset <id>` creates a new Session with that agent preset. It is rejected
together with `-s/--session`; omit `--new` and the preset applies to the new
Session created by exec.

`--title <text>` renames the Session after it opens and before the prompt.

`--tag <name>` tags the Session through the session-organizer plugin before the
prompt. Repeat the flag or pass a comma-separated list. The organizer Host owns
normalization: names are trimmed, whitespace runs become dashes,
case-insensitive duplicates collapse, and each tag is capped at 32 characters;
the CLI prints a warning when the Host changed a name. Tags also apply when
`-s/--session` resumes an existing Session. A Host without the plugin, or one
that predates the `session.tags` route, only prints a warning and runs the
prompt untagged.

### Markdown references

`/links` lists the structured references inside the loaded transcript's
markdown — links, images, autolinks and reference definitions — with their
raw targets, newest first. These are exactly the targets the rendered
transcript can hide: an image shows only its alt text, and a link shows only
its label while OSC 8 hyperlinks are enabled. `c` copies the raw target and
keeps the picker open for copying several; `enter` copies and closes; `o`
opens web targets (`http(s)://`) in the browser and declines other schemes. Only assistant and user message bodies are scanned; reasoning previews, notes and tool results are not.

### Prompt and output files

```sh
dsh-attach --exec -f prompts/nightly.md -o out/answer.md
```

- `-f/--prompt-file <path>` reads UTF-8 prompt text; a file that is empty after
  trimming is rejected.
- `-o/--output <path>` writes the final assistant text after the run when it is
  non-empty, creating parent directories. Stdout and `--json` output are
  unchanged.

### Machine-readable output

```sh
dsh-attach --exec --json -p "fix the failing test"
```

```json
{
  "ok": true,
  "sessionId": "session-...",
  "turn": 1,
  "text": "done",
  "reason": "complete",
  "failure": null,
  "usage": { "inputTokens": 1436, "outputTokens": 2 },
  "interactions": [],
  "error": null
}
```

A failed or interrupted run keeps the same shape and includes
`"sessionId": "<id or null>"` in the error object, for example
`{"ok":false,"sessionId":"session-...","error":{"code":"attach/exec-timeout","message":"..."}}`.

`--jsonl` streams newline-delimited progress events instead of one result. It is
incompatible with `--json`.

```json
{"type":"session.started","sessionId":"session-...","cwd":"/work"}
{"type":"reasoning.delta","sessionId":"session-...","text":"I should run the tests."}
{"type":"text.delta","sessionId":"session-...","text":"Running the test suite."}
{"type":"tool.call","sessionId":"session-...","callId":"call-1","name":"bash","arguments":"{\"command\":\"npm test\"}"}
{"type":"tool.result","sessionId":"session-...","callId":"call-1","name":"bash","ok":true,"output":"2 tests passed"}
{"type":"interaction","sessionId":"session-...","kind":"approval","requestId":"req-1","tool":"bash","callId":"call-1","reason":"needs write access","outcome":"rejected","decision":"non-interactive exec mode"}
{"type":"turn.end","ok":true,"sessionId":"session-...","turn":1,"text":"done","reason":"complete","failure":null,"usage":{},"interactions":[],"error":null}
```

- `text.delta` and `reasoning.delta` stream assistant chunks while the turn is
  awaiting completion.
- `tool.call.arguments` is always a string (objects are JSON-stringified) and is
  capped at 16384 characters; the event adds `"truncated":true` only when the
  cap was hit.
- `tool.result` carries `callId`, `name`, `ok`, and the human-readable `output`
  (content text or error message), capped the same way. A failed tool call has
  `ok: false`.

`turn.end` is the final event when the turn finishes (successfully or not). If
the runner throws (timeout, interrupt, closed connection), the final event is
`{"type":"error","ok":false,"sessionId":"<id or null>","error":{"code":"...","message":"..."}}`.
Exit codes are the same as the non-streaming modes (`130` for `SIGINT`, `143`
for `SIGTERM`).

### Model catalog

`--models` queries the Host's `model.catalog` and prints one `provider/model`
entry per line. Pipe or read those entries when choosing `--model` for a
dispatched task.

```sh
dsh-attach --models
dsh-attach --ssh build-box --models
```

`--models --json` prints the complete catalog object instead (including its
`default`, `routableProviders`, and per-group model/reasoning metadata). When
no routable model exists it prints `No models available.` and exits `0`.
`--models` cannot be combined with `--exec`, `--list`, preview, `--hot`, or
`--stdio-proxy`, but it works with `--ssh`, `--remote`, `--profile`,
`--endpoint`, and `--json`.

### Approval rules for exec

```toml
enabled = true
mode = "rules"

[[rules]]
id = "tests"
tool = "bash"
command_prefix = ["npm", "test"]

[[rules]]
id = "source"
tool = "write"
path_prefix = "src/"
```

```sh
dsh-attach --exec --json --approval-rules ./approval.toml -p "run the tests"
dsh-attach --exec --approval-rules @default -p "run the tests"
```

- A matching rule allows the call; a blocked or unmatched call follows
  `--approvals` (`deny` by default, or `host` to delegate to DSH Web).
- `mode = "review"` sends unmatched requests through the Host review route
  using `policy`; the Host's `displayReason` is forwarded to the reviewer.
- `enabled = false` makes the file invalid for an exec run.
- `--approve` overrides rules for the whole run.
- The file is explicit, so omitting `enabled` enables it; this differs from
  the TUI's default-off auto-approval config.
- `@default` resolves to `DSH_ATTACH_AUTO_APPROVE` when it is set and not
  `off`/`0`, otherwise to `$DSH_HOME/dsh-attach/auto-approve.toml`.
- Rules are not a security sandbox; the DSH permission/sandbox still applies.

## Multica integration

`dsh-attach-claude` is a thin Claude Code CLI compatibility adapter backed by
the same `runExec` path as `--exec`. It lets a Claude-compatible orchestrator
such as [Multica](https://github.com/multica-ai/multica) drive a live local or
remote DSH Session without a custom provider.

```sh
multica runtime profile create --runtime-type claude --command-name dsh-attach-claude

dsh-attach-claude -p "fix the failing test" --output-format stream-json
printf '%s\n' '{"type":"user","message":{"role":"user","content":"summarize this repo"}}' \
  | dsh-attach-claude --input-format stream-json --output-format stream-json
```

The adapter accepts the standard orchestration flags: `-p/--print`,
`--output-format text|json|stream-json`, `--input-format text|stream-json`,
`-r/--resume <session-id>`, `--model`, `--permission-mode`,
`--system-prompt`, `--append-system-prompt`, repeatable `--add-dir`, and
`--dangerously-skip-permissions`. Unknown flags are ignored so a newer
orchestrator flag cannot break a run.

- `stream-json` output emits `system/init`, throttled `assistant` text and
  thinking frames, `assistant` `tool_use`, `user` `tool_result`, and one final
  `result` per turn. `json` emits only the final result object; `text` prints
  the final assistant text. Diagnostics always go to stderr.
- `--input-format stream-json` reads NDJSON user messages from one open stdin
  and runs sequential turns against the Session established by the first turn.
  `--resume <session-id>` starts from an existing idle Session instead.
- `--model provider/model` is forwarded; Claude aliases such as `sonnet` fall
  back to the DSH default model instead of failing selection.
- `--permission-mode plan` maps to `read-only`; `default`, `acceptEdits`, and
  `bypassPermissions` map to `workspace-write`. Nothing silently escalates to
  `danger-full-access`.
- `--add-dir` and `DSH_ATTACH_ALLOW_DIRS` register extra writable roots.
  `DSH_ATTACH_ALLOW_DIRS` uses the platform path delimiter (`:` on Unix, `;`
  on Windows).
- A run carrying any `MULTICA_*` fact tags its Session `multica` (through the
  session-organizer plugin), so the All sessions panel can filter or group
  Multica runs. A Host without that plugin only warns and continues.

Environment overrides target a Host without adding non-Claude flags:

| Variable | Meaning |
|---|---|
| `DSH_ATTACH_REMOTE` | Remote alias from `$DSH_HOME/dsh-attach/remotes.toml`. |
| `DSH_ATTACH_SSH` | Raw SSH target (`user@host` or an SSH config alias). |
| `DSH_ATTACH_PROFILE` | DSH profile for local discovery or the remote Host. |
| `DSH_ATTACH_MODEL` | `provider/model` override; wins over `--model`. |
| `DSH_ATTACH_PERMISSION` | `read-only`, `workspace-write`, `danger-full-access`, or `auto`. |
| `DSH_ATTACH_CACHE_ROOT` | Cache root; defaults to `@session`. |
| `DSH_ATTACH_APPROVALS` | `deny` (default) or `host` (delegate to DSH Web). |
| `DSH_ATTACH_APPROVAL_RULES` | Scoped rules file or `@default`. |
| `DSH_ATTACH_ALLOW_DIRS` | Extra writable roots, path-delimiter separated. |
| `DSH_ATTACH_TIMEOUT` | Per-turn timeout in seconds; defaults to `0` (no internal limit, leaving timeouts to the orchestrator). |
| `DSH_ATTACH_WAIT_SUBAGENTS` | Wait for running background subagents before finishing a turn (default `1`; `0`/`false`/`off` disables). |

`--version` prints `2.1.0 (dsh-attach-claude <dsh-attach version>)` so a
Claude health check can probe the adapter without starting a Host.

`--mcp-config`, `--session-id`, `--max-turns`, and `--agents` are accepted but
ignored. The adapter maps the flags it can; per-run MCP servers must be
configured in the DSH profile. For the other Claude seams (the hooks bridge,
the `~/.claude.json` connector import, and Claude Code as a DSH subagent), see
[Which Claude integration?](../README.md#which-claude-integration).

## Agent Client Protocol (ACP)

`dsh-attach --acp` serves [Agent Client Protocol](https://agentclientprotocol.com)
v1 as newline-delimited JSON-RPC 2.0 on stdin/stdout. `dsh-attach-acp` is the
same adapter packaged as its own executable, with `DSH_ATTACH_*` environment
overrides. An ACP-compatible editor (Zed, JetBrains, Neovim, Emacs, or any
generic ACP client) can list, create, load, resume, prompt, and cancel live
local or remote DSH Sessions.

```sh
dsh-attach --acp                       # local Host; starts it when needed
dsh-attach --acp --ssh user@host       # remote Host through the SSH stdio proxy
dsh-attach-acp --remote win            # named remote alias
dsh-attach-acp --permission workspace-write --allow-dir ~/shared
```

stdout carries only protocol frames. Diagnostics go to stderr and the lifecycle
log (`--log <file|off>`, default `$DSH_HOME/dsh-attach/client.log`); prompt text
and tokens are never logged.

### Attached and standalone

`dsh-attach --acp` is *attached* ACP: it speaks ACP to the editor while driving
a Session in the already-running Host, so the editor gets the Host's live
frames, `session/load` replay, modes and commands, `allow_always` rules, and
remote SSH, and client-supplied `mcpServers` are ignored.

`dsh --profile acp` is DSH's *standalone* ACP profile: it boots its own Host
process, so the editor supplies MCP servers, model and reasoning effort, gets
`session/close` and automation, but cannot attach to the live Host. The two
share `$DSH_HOME/sessions` storage, not liveness: the standalone Host owns its
own JSONL store, and the store's cross-process lock prevents resuming a Session
that Desktop is actively writing.

| | Attached (`dsh-attach --acp`) | Standalone (`dsh --profile acp`) |
|---|---|---|
| Host | The running Host | A Host this process boots |
| MCP servers | DSH profile only; client `mcpServers` are ignored | Client-supplied |
| Choose when | The editor must see the user's live Sessions | No DSH app is running, or automation owns the agent |

Attached ACP can co-drive one Session with the TUI or other attach clients, but
concurrent co-driving is not turn-correlated.

### Zed

Add an external agent in `~/.config/zed/settings.json` (macOS:
`~/Library/Application Support/Zed/settings.json`):

```json
{
  "agent_servers": {
    "DeepSeek Harness": {
      "type": "custom",
      "command": "dsh-attach-acp",
      "args": []
    }
  }
}
```

For a remote Host, pass the SSH target (or a `--remote` alias) in `args`:

```json
{
  "agent_servers": {
    "DeepSeek Harness (remote)": {
      "type": "custom",
      "command": "dsh-attach-acp",
      "args": ["--ssh", "user@host"],
      "env": {}
    }
  }
}
```

The same configuration works with `"command": "dsh-attach"` and
`"args": ["--acp", "--ssh", "user@host"]` when the main CLI is on `PATH`.

### Generic ACP client

Spawn `dsh-attach-acp` (or `dsh-attach --acp`) as a child process and exchange
one JSON object per line. The agent speaks ACP v1:

- `initialize` → protocol version, `loadSession`, image/embedded-context prompt
  capabilities, `session/list`, `session/resume`, and
  `agentInfo: { name: "dsh-attach", version: "..." }`.
- `session/new`, `session/load`, `session/resume`, `session/list`,
  `session/set_mode`, `session/set_model`, `session/prompt`, and the
  `session/cancel` notification. `session/set_model` changes only that
  Session; it never writes the default model.
- `session/update` notifications stream `agent_message_chunk`,
  `agent_thought_chunk`, `tool_call`, `tool_call_update`,
  `current_mode_update`, and `session_info_update` for title changes.
- `session/list` reports each Session's DSH title. A client that wants to name
  a new Session can send `_meta.title` (or `title`) on `session/new`; the
  adapter renames it before the first prompt and announces the title.
- Approvals arrive as `session/request_permission` requests with
  `allow_once`, `allow_always`, and `reject_once` options. `allow_always`
  mirrors a narrow session rule to the Host when it supports
  `approval.session-allow`, then allows the call. A request that asks for
  `danger-full-access` offers only `allow_once` and `reject_once` and never
  creates a session rule, matching the TUI's safety boundary. DSH questions
  have no ACP equivalent, so the adapter cancels them cleanly.

`session/new`, `session/load`, and `session/resume` return DSH's four modes
(`read-only`, `workspace-write`, `danger-full-access`, `auto`); the model state
is included when the Host exposes `model.catalog`. `session/load` replays the
Session snapshot as `session/update` notifications before returning, including
`user_message_chunk` for historical user turns plus `agent_message_chunk`,
`tool_call`, and `tool_call_update`; `session/resume` skips that replay. Each
ACP session owns its own long-lived attach connection, so connection-scoped
grants survive across turns in that session and multiple sessions can run
concurrently.

Configured `--permission`, `--model`, `--allow-dir`, and `--cache-root` apply
when a session is opened. By default a turn waits for running background
subagents to finish (like `--exec`); `--no-wait-subagents` finishes on the
parent's `turn/end` instead. `session/cancel` aborts that wait immediately.

Execution stays on the DSH Host: the adapter implements no client-side `fs` or
`terminal` methods. Client-supplied `mcpServers` on `session/new`,
`session/load`, or `session/resume` are ignored with a warning because DSH uses
the MCP servers configured in its own Host profile.

For `dsh-attach-acp`, environment overrides are read only when the
corresponding flag is absent: `DSH_ATTACH_REMOTE`, `DSH_ATTACH_SSH`,
`DSH_ATTACH_PROFILE`, `DSH_ATTACH_CACHE_ROOT`, `DSH_ATTACH_PERMISSION`,
`DSH_ATTACH_MODEL`, `DSH_ATTACH_ALLOW_DIRS` (path-delimiter separated), and
`DSH_ATTACH_WAIT_SUBAGENTS` (`1`/`0`).

## Remote SSH

`--ssh <target>` attaches to a Host on another machine without opening a TCP
listener there. The local client spawns:

```text
ssh -T -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o ConnectTimeout=10 \
    [BatchMode] <target> -- dsh-attach --stdio-proxy [--profile ...] [--endpoint ...]
```

`--stdio-proxy` runs on the remote host, discovers that host's
`$DSH_HOME/dsh-attach/endpoint.json`, dials its Unix socket or Windows named
pipe, and pipes NDJSON frames over the SSH stdin/stdout stream. It intercepts
only the opening `hello` to replace the local client's empty token with the
descriptor token, so the token never leaves the remote machine and no Host
protocol change is involved.

```sh
dsh-attach --ssh user@host
dsh-attach --ssh user@host -s <session-id>
dsh-attach --ssh user@host --exec --jsonl -p "run the tests"
dsh-attach --ssh user@host --list --json
dsh-attach --ssh user@host --remote-bin ~/.local/bin/dsh-attach
dsh-attach --ssh user@host --ssh-opt "-o" --ssh-opt "StrictHostKeyChecking=accept-new"
dsh-attach --remote win
dsh-attach --ssh win
```

- `--exec`, `--list`, `--models`, and `--acp` always add `BatchMode=yes`; key or
  agent auth must be configured because no password prompt can appear.
- The remote executable is probed as `dsh-attach` on `PATH`,
  `$HOME/.local/bin/dsh-attach`, then
  `$HOME/.dsh/profiles/*/node_modules/.bin/dsh-attach`. `--remote-bin` skips the
  probe; on a Windows remote pass the resolved `.cmd` path.
- `--cwd`, `--allow-dir`, `--endpoint`, and `--cache-root` are remote paths and
  are not expanded locally. `--cache-root @cwd` is rejected because the local
  cwd is meaningless; use `@session` or an explicit remote path. `-f`, `-o`,
  `--log`, and `--approval-rules` remain local files.
- `--ssh` cannot be combined with `--socket` or `--hot`; `--remote` cannot be
  combined with `--ssh`, `--socket`, `--hot`, or `--stdio-proxy`.
  `--remote-bin` and `--ssh-opt` require `--ssh` or `--remote`.
- The header shows `ssh:<target>` (or `ssh:<alias>` when using a remote alias).
  `/desktop` is disabled because it would focus the local desktop, and local
  `HERDR_*` variables are not forwarded to the remote Host.
- A Host restart on the remote side is handled by reconnecting with a fresh
  SSH proxy, which re-discovers the new PID, socket path, and rotated token.

### Remote aliases

Define a named profile once, then use it for every session, `--exec`, `--list`,
or reconnect:

```sh
dsh-attach remote add win --ssh user@localhost \
  --ssh-opt -p2233 \
  --remote-bin "C:/Users/me/AppData/Roaming/npm/dsh-attach.cmd" \
  --profile desktop --cache-root @session

dsh-attach --remote win --list --json
dsh-attach --remote win --exec --jsonl -p "run the tests"
dsh-attach --ssh win -s <session-id>   # transparent alias lookup
```

`$DSH_HOME/dsh-attach/remotes.toml` stores the aliases; set
`DSH_ATTACH_REMOTES` to use another path. `dsh-attach remote list [--json]`,
`remote show <name> [--json]`, and `remote remove <name>` inspect or edit the
file. `remote add` refuses an existing name unless `--force` is passed, and
rejects `--cache-root @cwd`.

- `--remote` is mutually exclusive with `--ssh`, `--socket`, `--hot`, and
  `--stdio-proxy`.
- CLI `--profile`, `--remote-bin`, `--endpoint`, and `--cache-root` override
  the alias fields; repeated `--ssh-opt` values are appended to its options.
- The header and clean-exit reattach hint stay concise by printing
  `ssh:<alias>` and `dsh-attach --remote <alias> --reattach <id>` instead of
  repeating the raw SSH flags.

## Session listing

`--list` prints `ID`, `AGE`, `STATE`, `CWD`, and `TITLE`; subagent Sessions are
hidden unless `--all` is used. `STATE` is `approval`, `question`, `plan`, `running`,
`done`, `failed`, `blank`, or `idle`; older Hosts report only `running`,
`blank`, and `idle`. `--list --json` prints one object with the same filtering
and newest-first order, but no truncation:

```sh
dsh-attach --list --json
dsh-attach --list --json --all
```

```json
{
  "items": [
    {
      "sessionId": "session-...",
      "title": "nightly",
      "cwd": "/work/project",
      "updatedAt": 1730000000000,
      "running": false,
      "blank": false,
      "parentSessionId": null,
      "origin": "user",
      "agentPreset": "minimal",
      "model": { "provider": "provider", "model": "model" },
      "pending": null,
      "pendingKnown": true,
      "pendingComplete": true,
      "lastTurn": null,
      "unread": false
    }
  ]
}
```

`pending` is the highest-precedence interaction the bridge is holding
(`{kind, toolName, at, count}`); `pendingKnown` is false when the bridge cannot
see either kind of request, and `pendingComplete` is false when it sees some but
not all of them. `lastTurn` is the latest completed turn the Host observed
(`{turn, at, failed}`); `unread` means it ended since the terminal last opened
or acknowledged the Session. On older Hosts `pendingKnown` is false and
`pending`/`lastTurn` are null.

## Turn folding

Each turn groups reasoning and tools. Running work expands with live labels such
as `Analyzing the request`, `Preparing`, or `Running commands · npm test`.
Finished work collapses:

```text
▸ ✓ Completed at 23:44:23 · 2m 13s · 42 tool calls
```

Detail levels:

| Level | Behavior |
|---|---|
| `compact` | Fold running and completed turns. |
| `standard` | Open running turn; fold completed turns. |
| `verbose` | Expand turn work, tools, reasoning. |

`Ctrl+G` cycles; `/detail compact|standard|verbose` sets. Assistant replies stay
visible. `/status` and the activity line show timing and activity.

## Sessions

No arguments opens the Sessions board. Rows are grouped by what needs you:
`Needs you` (approval, question, or plan review), `Working`, `Finished` (a turn
ended since you last opened it), and `Idle`. Each row shows title/workspace,
status detail, subagent count, and age.

Status marks: `!` needs you, `●` working, `✓` done, `✕` failed; idle rows have
no mark. `◆` pinned, `★` current. Precedence is pending interaction > running >
unread completion > idle, matching the Web sidebar. `Finished` means the turn
ended since your last visit, not that every background job or subagent stopped.

The board refreshes every couple of seconds while open. Refreshes keep the
same session selected, and rows stay frozen while a search query is active. A
large `Idle` group starts collapsed when other groups have rows; expand it with
`Enter` or `Right` on the header. Search still matches collapsed rows. `Tab` cycles
All/Needs/Working/Finished; `Space` expands read-only details. Pending rows show
the tool name, not the full command: open the session to approve with the full
risk context.

Picker keys: `n` new, `f` fork, `a` archive/unarchive, `p` pin/unpin,
`Ctrl+A` archived, `Enter` open, `Space` details, `Tab` filter, `F` fullscreen,
`Esc` close (details first), `Ctrl+U`/`Ctrl+W`/`Backspace` search.

Status comes from the Host's `session.status` capability. Older Hosts show
`Working` and `Idle` only. When approvals or questions are answered by the Web
UI, the footer points at the Web UI for those pending states instead of
guessing.

```text
dsh-attach -s <id> / --reattach <id>
/session new [cwd] [--preset <id>]
/session rename <title>
/session fork [id]
/session archive [id] [--stop]
/session unarchive <id>
/session pin|unpin [id]
/session presets | /session preset [id]
```

`[id]` defaults to the open session. Archive refuses running work unless
`--stop`. DSH has no Session deletion; `/session delete` reports that.

Agent presets apply to new sessions. `/session presets` shows the roster;
`/session preset <id>` picks; `/session new --preset <id>` overrides once.

## Cache root

`dsh-attach --cache-root <path|@cwd|@session>` keeps language-tool caches out
of the home directory for every model shell call. It is off by default.

- `<path>`: use this directory as the cache root.
- `@cwd`: use `<launch directory>/.cache`.
- `@session`: use `<session workspace>/.cache`; changing sessions resolves
  against each session's own workspace.
- With `--ssh`, explicit paths are remote paths and are not expanded; `@cwd`
  is rejected. `@session` and explicit remote paths still work.

The Host derives `CLJ_CACHE`, `GITLIBS`, `GRADLE_USER_HOME`, `LEIN_HOME`,
`COURSIER_CACHE`, `PIP_CACHE_DIR`, `npm_config_cache`, `CARGO_HOME`,
`GOMODCACHE`, `GOCACHE`, and `MAVEN_ARGS` from the root. The cache root must
already be writable under the session sandbox, or model shell calls receive the
usual sandbox denial.

Clojure's Maven repository is configured by `deps.edn` `:mvn/local-repo` rather
than an environment variable; add it to `~/.clojure/deps.edn` or the project's
`deps.edn` when `--cache-root` should cover Clojure's Maven artifacts too.

Several terminals may follow the same session: the newest non-empty Herdr
environment and the newest non-null cache root are merged independently, so a
terminal that only forwards a cache root never erases another terminal's Herdr
facts, and one that only forwards Herdr facts never erases another terminal's
cache root. When `@session` cannot be resolved (the Host cannot read the session
workspace cwd without resuming it), the cache root is disabled and the client
reports it once. A superseded open is ignored for that report.

## Prompts and queue

`Enter` sends and follows the live edge. While a turn runs, prompts queue.
Activity shows `queued`; pending messages appear above the composer.

```text
/steer <text>   interrupt and steer
/queue <text>   queue
/queue          manage pending messages
```

Queue manager: `Enter` details, `e` edit, `s` steer now, `d` twice remove,
`r` refresh, `Esc` close.

`Esc` twice (750 ms) or `/cancel` stops the turn. First `Esc` shows the hint.

Images: `Ctrl+V`/`Cmd+V`, `Ctrl+Shift+V`, or `/image paste`. `Ctrl+V` falls back
to text if no image. `/image list`, `/image clear`. Max 8 images. No file upload
or `@` indexing.

## History and search

Initial snapshot: 300 messages (Host `historyMessages`). Activity shows
`earlier history not loaded` when more exist.

- `Ctrl+R` or `/history` loads one older page anchored to the viewport.
- `Ctrl+L`, `Ctrl+End`, or sending returns to the live edge.
- `PgUp`/`PgDn` and alternatives scroll; `Ctrl+Home`/`Ctrl+End` jump.
- `/find <text>` jumps; bare `/find` opens search.
- Following keeps 5,000 rows; 10,000 hard cap; paging ceiling 25,000.

Prompt history is per run, max 100. Drafts survive history browsing.

## `/btw`

```text
/btw <question>
```

Answers from the conversation the main model can see: system/project context,
messages, and tool results, excluding the reply still being written. It does
not queue, interrupt, or enter the conversation; there are no tools. The
answer streams into the overlay and stays out of session history. If a model
emits tool-call markup anyway, it is stripped; if the model tried to use a
tool, the card tells you to press `f` for a tool-enabled fork.

`/btw` is deliberately ephemeral: it writes no session log event and reuses the
prompt-cache prefix, which is what keeps it cheap. DSH 0.3's native
`sidechat.fork` is a different feature: it creates a durable side conversation
(`origin: 'side'`). It is contract-only in 0.3.0-rc.1, so the TUI keeps `/btw`
and the bridge advertises a `sidechat` capability only when the Host exposes
`sidechat.fork`. The TUI has no `/side` command.

A later side question replays the last 20 completed asides, so follow-ups work;
`x` clears them. Bare `/btw` reopens the latest. `Esc` cancels a pending
answer, `Space`/`Enter` dismiss the card, `c` copies the raw Markdown, `[`/`]`
navigates earlier asides, `Up`/`Down` scroll, and `F` toggles full screen
for reading or selecting a long answer.

`f` starts a background fork subagent with full tools while the main session
stays open; its report is announced in the transcript and the child appears in
`/subagent list`. Hosts without the fork-subagent route fall back to a Session
fork. One side question runs at a time.

## Goals and plans

```text
/goal                         status
/goal <objective>             create and arm
/goal edit [objective]        edit
/goal pause|resume            pause/resume
/goal complete|clear          confirm with y
```

`/plan` enters plan mode; `/plan <message>` enters and steers;
`/plan off|exit` leaves; `/plan status` shows state. Plan approval uses the
normal question panel.

## Todos and skills

`/todo` shows pending/in-progress/completed items; activity shows counts.

`/skills` opens a searchable picker. `Enter` runs a skill, or inserts
`/skill-name ` when the skill advertises an argument hint. `Tab` always inserts
the command so arguments can be typed.

`/skills list` prints the catalog; `/skills show <name>` shows instructions;
`/skills run <name> [args...]` invokes a skill explicitly. User skills also
complete as `/name` with a `skill` label and argument hint, unless shadowed.

## Links

`/links` collects the references in assistant and user message bodies from the
loaded transcript; reasoning, notes and tool output are ignored. `Enter` copies
the selected URL to the system clipboard and `o` opens it with the platform
browser. This is the fallback for terminals that do not support OSC 8
hyperlinks.

## Rewind

`/rewind` opens a picker of loaded user messages. Selecting one replaces that
message and everything after it on the model-visible surface in the same
session. `/rewind <seq>` selects a sequence directly.

This is conversation-only: workspace files are unchanged, the durable event
log still contains the old events, and the client removes the rewound rows from
the loaded transcript. Cancel a running turn before rewinding.

## Desktop focus

`/desktop` raises DSH Desktop and selects the current session by id. The TUI
writes one request to a loopback bridge and opens `dsh://open`; the web client
half bundled with `dsh-attach` polls the bridge and calls the harness's
`uiWorkspace.openSession()`. The session id is never passed through the `dsh`
protocol. In `--ssh` mode `/desktop` is disabled: the remote session cannot
focus the local DSH Desktop.

The bridge listens on `127.0.0.1:39765`; requests expire after 30 seconds. The
web client half loads only in the Web/Desktop client, so restart DSH Desktop once
after installing this version. No Accessibility permission is required.

## Approvals

| Key | Action |
|---|---|
| `y` | Allow once. |
| `n` | Reject. |
| `s` | Allow this session: derive one narrow rule from this call and auto-allow matches. |
| `a` | Always allow: preview the same rule, append it to `auto-approve.toml`, then allow. |
| `r` | Reject now, then send a short note to steer or queue guidance for the model. |
| `w` | Under `workspace-write`, grant the target's parent directory as a writable root, then allow. |
| `Enter`/`d`/`e` | Full details. |
| `Esc` | Detach; another client/timeout may answer. |

The card itself shows the facts that change the decision: a sandbox escalation
(`workspace-write → danger-full-access`), the model's `justification` when it
differs from the reason, and a target path with an `outside workspace` marker.
`danger-full-access` is highlighted and `s`/`a` are labelled `DANGER`; the rule
then repeats that full access only for this session or this exact policy entry.
`w` appears only for a file tool under `workspace-write` whose target lies
outside the session workspace, including when the model asked for
`danger-full-access`; it is the narrower alternative to granting everything.

Details are scrollable; `Esc`/`q` returns. Routing modes (`tui`, `auto`, `web`,
`off`), grace periods, and optional whitelist + LLM auto-approval are in
[Configuration](configuration.md).

```text
/approvals             status
/approvals on|off      enable or disable
/approvals add <json>  append a rule
/approvals remove <id> remove a rule
/approvals suggest     propose a rule from the last approval

/sandbox                    list this session's runtime writable roots
/sandbox allow-dir <path>   register a directory for this session
/sandbox revoke-dir <path>  remove a registered directory
```

Edit `auto-approve.toml` for mode, policy, full-access, and limits; it reloads
within 2 seconds.

`/approvals suggest` asks the model for a rule based on the last approval; it is
saved only after `y` confirmation. Late attach replays pending requests on
Host 0.8.0+.

### Session rules and writable roots

`s` and `a` share one deterministic rule: the bash program plus subcommand
(`npm test`), or the exact resolved path for a file tool. It never copies
arguments such as image tags, revisions, or inline code. The rule is:

- **scoped** to this session and to the sandbox the call requested;
- **in memory** for `s`; cleared on session switch or client restart;
- **mirrored to the Host** when it advertises `approval.session-allow`, so a
  matching later call is allowed inside the `approval/request` waterfall
  without opening a panel in any terminal. Other terminals and `--exec` share
  that decision. A failing or absent mirror leaves the client-only behavior.

Host-side matching fails closed: a missing `callId`, a missing tool call in the
session log, arguments that are not a JSON object, an unparseable shell line, or
a `danger-full-access` request without an explicit full-access rule all fall
back to the normal interactive approval.

A background `/btw fork` child approval reaches the parent terminal but belongs
to another session, so its panel offers only allow, reject, details, and detach.
`approvals: off` also takes precedence: mirrored rules are not evaluated.

`w` and `/sandbox allow-dir` call `ctx.sandboxPolicy.registerWritableRoot()`.
Grants are runtime-only: they disappear on detach, session switch, Host restart,
or resume/fork. The path must be an existing absolute physical directory;
`--cache-root` is registered automatically when a session opens. A Host without
`sandboxPolicy` (or a missing directory) is reported as unsupported/not
registered and never blocks session open.

## Questions

| Key | Action |
|---|---|
| `Up`/`Down`/`Ctrl+P`/`Ctrl+N` | Move. |
| `Space` | Toggle/select. |
| `Enter` | Select/advance/submit text. |
| `1`–`9` | Select by number. |
| `c` | Custom text. |
| `s` | Skip batch. |
| `Esc` | Detach from this client. |

Answers submit as one batch. `Esc` does not answer.

## Subagents

Header/activity show lineage counts, e.g. `agents 1/27`.

```text
/subagent list
/subagent continue <id> <message>
/subagent interrupt [id]
/subagent parent
/subagent peek
```

Picker: `Enter` history, `c` continue, `x` stop. History is read-only; back with
`Backspace` (empty composer), `Alt+Left`, `Esc` when idle, or `/parent`.

Continuation needs a continuable child with a live direct parent. Interrupt
confirms with `y`; it acknowledges cancellation, not quiescence. One-shot or
external children stop permanently. No new subagent dispatch or parent approval
routing from the TUI.

## Jobs

`/job list` shows live jobs first. `Enter` opens live output, `r` refreshes,
`k` twice stops. Direct: `/job output <id>`, `/job kill <id>`. Output view:
page/arrow/`Home`/`End`/`g`/`G`; `Enter`/`d` full details; `Esc`/`q` back.
Viewing uses the observer cursor and does not consume model output.

Requires Host job routes and registry.

## Reattach and reconnect

Clean exit prints:

```text
Reattach with:
  dsh-attach --reattach <session-id>
```

Preserves profile, endpoint, theme; suppress with `DSH_ATTACH_NO_EXIT_HINT=1`.
Signal/crash exits do not print it.

After Host restart or a dropped connection, the client retries and reopens the
session; `/reconnect` forces it. A durably interrupted last turn gets one
continuation prompt with a stable request id — the same id for every terminal
reconnecting to that turn, so only one resume is submitted. This arms on both
a fresh `--reattach` after the restart and an in-place reconnect, and waits
for the first snapshot however long it takes. `DSH_ATTACH_AUTO_RESUME=0`
disables it. Pending approvals or questions from the old process may be lost.

Remote mode is stricter and more forgiving at the same time:

- SSH keepalives (`ServerAliveInterval=10`, `ServerAliveCountMax=3`) detect a
  dead link. The heartbeat request is additionally bounded (5s in remote mode);
  a timeout treats the connection as half-open and forces a fresh SSH proxy.
- Reconnect failures back off `1s, 2s, 5s, 10s, 15s` with jitter and a 15s
  connect timeout. Non-retryable errors such as `attach/ssh-auth`,
  `attach/ssh-remote-bin`, or `attach/ssh-failed` stop automatic retries and
  show what to fix.
- After reconnecting on the same session, the client re-mirrors session
  approval rules (`s`) and re-grants writable roots (`w`/`/sandbox allow-dir`)
  best-effort, so a short drop does not break an in-flight turn.
- Remote `--exec` also survives a mid-turn drop: it reconnects for up to 60
  seconds, re-opens the same session, re-applies `--allow-dir` roots, and
  inspects the fresh snapshot. If the turn finished while disconnected it
  returns the final assistant text and usage as a normal success; if it is
  still running it resumes waiting. If the window expires it fails with
  `attach/closed` and keeps `sessionId` for `-s`.

## Multiple terminals

TUI-mode approvals/questions broadcast to all TUIs on the session; first answer
wins. With `approvals: first-win`, the terminal and native Web approval panels
are opened together; the first accepted answer wins and the companion closes
the Web panel. The terminal follows one session at a time; other sessions keep running.

## Mouse and focus

Default is button-motion tracking (`1002`); `DSH_ATTACH_FULL_MOUSE=1` enables
all-motion (`1003`); `DSH_ATTACH_NO_MOUSE=1` disables mouse/focus reporting.
Focus loss hides the empty-composer cursor.
