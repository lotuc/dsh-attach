/**
 * Agent Client Protocol (ACP) v1 server for DeepSeek Harness.
 *
 * Editors and IDEs that speak ACP (Zed, JetBrains, Neovim, Emacs, …) spawn this
 * adapter and exchange newline-delimited JSON-RPC 2.0 frames over stdin/stdout.
 * The adapter is intentionally a transport shim: the DSH Host still owns tool
 * execution, the sandbox, approvals, questions, and MCP servers. There is no
 * client-side fs/terminal implementation and no Host protocol change.
 *
 * Architecture:
 * - one long-lived {@link AttachClient} per ACP session, so connection-scoped
 *   grants (`approval.session-allow`, `sandbox.allowDir`) survive across turns;
 * - one lazily connected control client for `session/list` and `model.catalog`;
 * - every diagnostic goes to stderr and the lifecycle log. stdout is reserved
 *   for valid JSON-RPC 2.0 frames.
 */
import { StringDecoder } from 'node:string_decoder';

import { AttachClient } from './connection.js';
import { connectWithAutostart } from './autostart.js';
import { parseArgs, normalizeOptions } from './cli.js';
import { parseModelSelection } from './exec-options.js';
import { isPermissionPreset, normalizePermissionCatalog, permissionPresetValues } from './permission-presets.js';
import { envText, hostSupports, messageOf, splitAllowDirs } from './helpers.js';
import { ClientLog, resolveLogPath } from './log.js';
import { VERSION } from '../shared/version.js';
import { normalizeSessionRule, sessionRuleFrom } from '../shared/session-allow.js';
import { failureText, turnFailure } from './turn-failure.js';
import {
  AcpError,
  agentCapabilities,
  invalidParams,
  modelStateFromCatalog,
  negotiateProtocolVersion,
  permissionOptionsFor,
  permissionOutcomeOf,
  permissionToolCallOf,
  promptFromContent,
  rememberToolCall,
  requestedSandboxOf,
  sessionModes,
  sessionUpdatesFromSnapshot,
  toolArguments,
  toolCallUpdateOf,
  toolResultUpdateOf,
} from './acp-protocol.js';

/** Hard cap for one inbound ACP line; a prompt or snapshot cannot exceed it. */
export const MAX_ACP_LINE_BYTES = 32 * 1024 * 1024;
/** Default time to wait for the initial snapshot after `session.open`. */
export const DEFAULT_SNAPSHOT_TIMEOUT_MS = 30_000;
/** How long a normal stdin EOF waits for already-buffered requests to respond. */
export const STDIN_EOF_DRAIN_MS = 2_000;
const DEFAULT_SUBAGENT_POLL_MS = 1_000;
const DEFAULT_SUBAGENT_GRACE_MS = 1_500;
const MAX_CLOSED_INTERACTIONS = 64;
const FALSEY = new Set(['0', 'false', 'off', 'no']);
/**
 * A permission dialog settled by another answerer (for example DSH Web
 * first-win) or by the Host. `#answerInteractive` exits without responding.
 */
const PERMISSION_SETTLED_EXTERNALLY = Symbol('acp.permission.settledExternally');

export const ACP_HELP = `dsh-attach-acp — serve Agent Client Protocol (ACP) v1 for DeepSeek Harness

Usage:
  dsh-attach-acp [options]

The adapter reads JSON-RPC 2.0 frames from stdin and writes them to stdout.
Diagnostics always go to stderr. Point an ACP-compatible editor (Zed,
JetBrains, Neovim, Emacs, …) at this executable.

Options:
      --remote <alias>  use a named remote profile from
                        $DSH_HOME/dsh-attach/remotes.toml (or $DSH_ATTACH_REMOTES)
      --ssh <target>    attach to a remote DSH over SSH (user@host or an
                        ~/.ssh/config alias)
      --ssh-opt <arg>   extra argument forwarded to ssh (repeatable)
      --remote-bin <path>
                        remote dsh-attach executable
      --profile <name>  only consider endpoints written by this profile
      --endpoint <file> read this endpoint descriptor
      --socket <path>   connect to this socket or Windows named pipe directly
      --token <token>   token for --socket
  -C, --cwd <path>      default working directory for session/new
      --cache-root <path|@cwd|@session>
                        keep tool caches under this directory
      --permission <read-only|workspace-write|danger-full-access|auto>
                        apply this permission to each opened session
      --model <provider/model>
                        select this provider/model for each opened session
      --allow-dir <path>
                        register a writable root (repeatable)
      --no-wait-subagents
                        finish a turn on turn/end without waiting for running
                        background subagents
      --log <file|off>  lifecycle log (default $DSH_HOME/dsh-attach/client.log)
  -v, --version         print the adapter version
  -h, --help            show this help

Environment:
  DSH_ATTACH_REMOTE          remote alias
  DSH_ATTACH_SSH             raw SSH target
  DSH_ATTACH_PROFILE         DSH profile for local discovery or the remote Host
  DSH_ATTACH_CACHE_ROOT      cache root
  DSH_ATTACH_PERMISSION      read-only|workspace-write|danger-full-access|auto
  DSH_ATTACH_MODEL           provider/model
  DSH_ATTACH_ALLOW_DIRS      extra writable roots, separated by the platform
                             path delimiter
  DSH_ATTACH_WAIT_SUBAGENTS  1 (default) waits for running subagents; 0 disables

Examples:
  dsh-attach-acp
  dsh-attach-acp --ssh user@host
  dsh-attach-acp --remote win --permission workspace-write
  dsh-attach --acp --model provider/model
`;

function isAcpError(error) {
  return error instanceof Error && typeof error.code === 'number';
}

function normalizeError(error, fallback = -32000) {
  if (isAcpError(error)) return error;
  return new AcpError(messageOf(error), fallback, {
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
  });
}

/**
 * Fill adapter options from `DSH_ATTACH_*` variables without overriding an
 * explicit CLI flag. Called before `normalizeOptions` so aliases and path rules
 * resolve exactly like the main CLI.
 *
 * @param {Record<string, any>} options
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, any>}
 */
export function applyAcpEnvDefaults(options, env = process.env) {
  const remote = envText(env, 'DSH_ATTACH_REMOTE');
  const ssh = envText(env, 'DSH_ATTACH_SSH');
  if (options.remote === undefined && options.ssh === undefined) {
    if (remote !== undefined) options.remote = remote;
    else if (ssh !== undefined) options.ssh = ssh;
  }
  for (const [key, name] of [
    ['profile', 'DSH_ATTACH_PROFILE'],
    ['cacheRoot', 'DSH_ATTACH_CACHE_ROOT'],
    ['permission', 'DSH_ATTACH_PERMISSION'],
    ['model', 'DSH_ATTACH_MODEL'],
  ]) {
    if (options[key] !== undefined) continue;
    const value = envText(env, name);
    if (value !== undefined) options[key] = value;
  }
  if (options.allowDirs === undefined) {
    const value = envText(env, 'DSH_ATTACH_ALLOW_DIRS');
    if (value !== undefined) options.allowDirs = splitAllowDirs(value);
  }
  if (options.waitSubagents === undefined) {
    const value = envText(env, 'DSH_ATTACH_WAIT_SUBAGENTS');
    if (value !== undefined) options.waitSubagents = !FALSEY.has(value.toLowerCase());
  }
  return options;
}

/**
 * Parse standalone `dsh-attach-acp` arguments. `--acp` is implied.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, any>}
 */
function parseAcpArgs(argv = [], env = process.env) {
  const options = parseArgs(argv);
  options.acp = true;
  if (options.help === true || options.version === true) return options;
  applyAcpEnvDefaults(options, env);
  return normalizeOptions(options, env);
}

/**
 * Connect one AttachClient for an ACP session or the control client.
 *
 * @param {AttachClient} client
 * @param {Record<string, any>} options
 * @param {{env?: NodeJS.ProcessEnv, stderr?: {write: Function}}} [io]
 * @returns {Promise<AttachClient>}
 */
export async function connectAcpClient(client, options, {
  env = process.env,
  stderr = process.stderr,
} = {}) {
  const remote = typeof options.ssh === 'string' && options.ssh !== '';
  try {
    if (remote) {
      // An ACP client is non-interactive: never block on an SSH password prompt.
      await client.connect({
        ssh: options.ssh,
        sshOpts: options.sshOpts ?? [],
        remoteBin: options.remoteBin,
        endpoint: options.endpoint,
        profile: options.profile,
        batchMode: true,
        timeoutMs: 15_000,
      });
    } else {
      await connectWithAutostart(client, {
        endpoint: options.endpoint,
        socketPath: options.socketPath,
        token: options.token,
        profile: options.profile,
      }, {
        autoStart: env?.DSH_ATTACH_NO_START !== '1',
        onLaunch: (launch) => stderr.write(`dsh-attach-acp: starting ${launch.label}...\n`),
        onWait: (timeoutMs) => stderr.write(
          `dsh-attach-acp: waiting up to ${Math.round(timeoutMs / 1000)}s for the attach bridge...\n`,
        ),
      });
    }
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

/**
 * One ACP session: a long-lived connection, its tool-call index, and at most
 * one active prompt turn.
 */
class SessionHandle {
  constructor(sessionId, client, { cwd = null } = {}) {
    this.sessionId = sessionId;
    this.client = client;
    this.cwd = cwd;
    this.snapshot = null;
    this.snapshotWaiter = null;
    this.title = null;
    this.currentPermission = null;
    this.currentModel = null;
    this.toolCalls = new Map();
    /** Host requestId -> the outbound ACP request id currently on screen. */
    this.pendingPermissions = new Map();
    /** requestIds settled before their ACP request was created. */
    this.closedRequests = new Set();
    /** A cancelled turn may still emit trailing frames and a stale turn/end. */
    this.cancelledTurnPending = false;
    this.turn = null;
    this.interactiveChain = Promise.resolve();
    this.closed = false;
    this.disposed = false;
    this.listeners = {};
  }
}

/** Last durable title in a snapshot's records, or null. */
function titleFromRecords(records) {
  let title = null;
  for (const record of Array.isArray(records) ? records : []) {
    const event = record?.type === 'event' ? record.event : (record?.event ?? record);
    if (event === null || typeof event !== 'object' || event.type !== 'session/title') continue;
    const value = event.data !== null && typeof event.data === 'object' ? event.data.title : undefined;
    if (typeof value === 'string' && value.trim() !== '') title = value.trim();
  }
  return title;
}

/** The ACP JSON-RPC server. Exported for tests and embedders. */
export class AcpServer {
  #options;
  #env;
  #stdin;
  #stdout;
  #stderr;
  #log;
  #createClient;
  #sessions = new Map();
  /** Handles being opened/loaded; owned by a request that has not installed them. */
  #pendingHandles = new Set();
  #control = null;
  #controlPromise = null;
  #controlCloseListener = null;
  /** Normalized 0.3 permission preset catalog, fetched once and refreshed on demand. */
  #permissionCatalog = null;
  #pending = new Map();
  /** In-flight inbound requests/notifications, drained on a normal stdin EOF. */
  #inFlight = new Set();
  #nextId = 1;
  #decoder = new StringDecoder('utf8');
  #buffer = '';
  #bufferBytes = 0;
  #discardingOversizedLine = false;
  #outQueue = [];
  #draining = false;
  #onDrain = null;
  #maxLineBytes;
  #stopped = false;
  #stopReason = null;
  #closed = false;
  #started = false;
  #shutdownDone = false;
  #closeResolve = null;
  #closePromise = null;
  #signalHandlers = new Map();
  #snapshotTimeoutMs;
  #subagentPollMs;
  #subagentGraceMs;
  #installSignals;
  #onData;
  #onEnd;
  #onStdinError;
  #onStdoutError;

  /**
   * @param {{options?: Record<string, any>, env?: NodeJS.ProcessEnv,
   *   stdin?: AsyncIterable<Buffer|string>&{on: Function, off: Function, pause?: Function},
   *   stdout?: {write: Function}, stderr?: {write: Function},
   *   log?: {event: Function, path?: string|null}|null,
   *   createClient?: (context: {kind: 'session'|'control', options: Record<string, any>,
   *     env: NodeJS.ProcessEnv, stderr: {write: Function}}) => Promise<object>,
   *   snapshotTimeoutMs?: number, subagentPollMs?: number, subagentGraceMs?: number,
   *   maxLineBytes?: number, installSignals?: boolean}} [config]
   */
  constructor({
    options = {},
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    log = null,
    createClient,
    snapshotTimeoutMs = DEFAULT_SNAPSHOT_TIMEOUT_MS,
    subagentPollMs = DEFAULT_SUBAGENT_POLL_MS,
    subagentGraceMs = DEFAULT_SUBAGENT_GRACE_MS,
    maxLineBytes = MAX_ACP_LINE_BYTES,
    installSignals,
  } = {}) {
    this.#options = options;
    this.#env = env;
    this.#stdin = stdin;
    this.#stdout = stdout;
    this.#stderr = stderr;
    this.#log = log;
    this.#createClient = createClient ?? defaultCreateClient;
    this.#snapshotTimeoutMs = Number.isFinite(snapshotTimeoutMs) && snapshotTimeoutMs > 0
      ? snapshotTimeoutMs
      : DEFAULT_SNAPSHOT_TIMEOUT_MS;
    this.#subagentPollMs = Number.isFinite(subagentPollMs) && subagentPollMs >= 0
      ? subagentPollMs
      : DEFAULT_SUBAGENT_POLL_MS;
    this.#subagentGraceMs = Number.isFinite(subagentGraceMs) && subagentGraceMs >= 0
      ? subagentGraceMs
      : DEFAULT_SUBAGENT_GRACE_MS;
    this.#maxLineBytes = Number.isFinite(maxLineBytes) && maxLineBytes > 0
      ? Math.trunc(maxLineBytes)
      : MAX_ACP_LINE_BYTES;
    this.#installSignals = installSignals ?? stdin === process.stdin;
    this.#onData = (chunk) => this.#handleData(chunk);
    this.#onEnd = () => this.#handleEnd();
    this.#onStdinError = (error) => {
      this.#log?.event('acp.stdin-error', { message: messageOf(error) });
      this.#stop('stdin-error');
    };
    this.#onStdoutError = (error) => {
      this.#log?.event('acp.stdout-error', { message: messageOf(error) });
      this.#stop('stdout-error');
    };
  }

  /** Start serving until stdin closes or a signal arrives. */
  async run() {
    if (this.#started) throw new Error('ACP server is already running');
    this.#started = true;
    this.#closePromise = new Promise((resolve) => {
      this.#closeResolve = resolve;
    });
    if (this.#stopped) this.#closeResolve();
    this.#log?.event('acp.start', {
      version: VERSION,
      remote: typeof this.#options.ssh === 'string' && this.#options.ssh !== '',
      profile: this.#options.profile ?? null,
      cacheRoot: this.#options.cacheRoot ?? null,
      permission: this.#options.permission ?? null,
      model: this.#options.model ?? null,
      allowDirs: Array.isArray(this.#options.allowDirs) ? this.#options.allowDirs : [],
      waitSubagents: this.#options.waitSubagents !== false,
      logPath: this.#log?.path ?? null,
    });
    this.#installInput();
    if (this.#stdin.readableEnded === true) {
      this.#stop('stdin-end');
    }
    await this.#closePromise;
    await this.#shutdown();
    return 0;
  }

  /** Stop serving. Safe to call more than once. */
  stop(reason = 'stop') {
    this.#stop(reason);
  }

  #installInput() {
    this.#stdin.on('data', this.#onData);
    this.#stdin.on('end', this.#onEnd);
    this.#stdin.on('close', this.#onEnd);
    this.#stdin.on('error', this.#onStdinError);
    this.#stdout.on?.('error', this.#onStdoutError);
    if (!this.#installSignals) return;
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const handler = () => this.#stop(signal);
      this.#signalHandlers.set(signal, handler);
      process.once(signal, handler);
    }
  }

  #removeInput() {
    this.#stdin.off?.('data', this.#onData);
    this.#stdin.off?.('end', this.#onEnd);
    this.#stdin.off?.('close', this.#onEnd);
    this.#stdin.off?.('error', this.#onStdinError);
    this.#stdout.off?.('error', this.#onStdoutError);
    this.#stdin.pause?.();
    for (const [signal, handler] of this.#signalHandlers) process.off(signal, handler);
    this.#signalHandlers.clear();
  }

  #stop(reason) {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#stopReason = reason;
    this.#log?.event('acp.stop', { reason });
    this.#closeResolve?.();
  }

  #handleEnd() {
    const tail = this.#decoder.end();
    if (tail !== '') this.#feed(tail);
    if (this.#discardingOversizedLine) {
      // The EOF terminated an oversized line already reported once.
      this.#buffer = '';
      this.#discardingOversizedLine = false;
    } else if (this.#buffer.trim() !== '') {
      const line = this.#buffer;
      this.#buffer = '';
      this.#handleLine(line);
    }
    this.#stop('stdin-end');
  }

  #handleData(chunk) {
    if (this.#closed) return;
    const text = Buffer.isBuffer(chunk) ? this.#decoder.write(chunk) : String(chunk);
    this.#feed(text);
  }

  #feed(text) {
    if (text === '') return;
    const startScan = this.#buffer.length;
    this.#buffer += text;
    this.#bufferBytes += Buffer.byteLength(text, 'utf8');
    let index = this.#buffer.indexOf('\n', startScan);
    if (index >= 0) {
      let start = 0;
      while (index >= 0) {
        const line = this.#buffer.slice(start, index);
        start = index + 1;
        index = this.#buffer.indexOf('\n', start);
        if (this.#discardingOversizedLine) {
          // The newline ends the oversized line; subsequent bytes are fresh.
          this.#discardingOversizedLine = false;
          continue;
        }
        if (Buffer.byteLength(line, 'utf8') > this.#maxLineBytes) {
          this.#sendError(null, -32700, 'Parse error: inbound line is too large');
          continue;
        }
        this.#handleLine(line);
      }
      this.#buffer = start === this.#buffer.length ? '' : this.#buffer.slice(start);
      this.#bufferBytes = this.#buffer === '' ? 0 : Buffer.byteLength(this.#buffer, 'utf8');
    }
    if (this.#buffer !== '' && this.#bufferBytes > this.#maxLineBytes) {
      // Drop the partial line and discard bytes until its newline so the tail
      // cannot be mistaken for a fresh frame.
      this.#buffer = '';
      this.#bufferBytes = 0;
      if (!this.#discardingOversizedLine) {
        this.#discardingOversizedLine = true;
        this.#sendError(null, -32700, 'Parse error: inbound line is too large');
      }
    }
  }

  #handleLine(line) {
    const text = line.replace(/^\uFEFF/u, '').trim();
    if (text === '') return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      this.#sendError(null, -32700, 'Parse error');
      return;
    }
    if (Array.isArray(message)) {
      this.#sendError(null, -32600, 'Batch requests are not supported');
      return;
    }
    if (message === null || typeof message !== 'object') {
      this.#sendError(null, -32600, 'Invalid Request');
      return;
    }
    const hasId = message.id !== undefined && message.id !== null;
    if (typeof message.method !== 'string') {
      if ((Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')) && hasId) {
        this.#onResponse(message);
      } else {
        // Invalid request object without an id (or an id-less response): still
        // answer per JSON-RPC instead of silently ignoring it.
        this.#sendError(hasId ? message.id : null, -32600, 'Invalid Request');
      }
      return;
    }
    if (message.jsonrpc !== '2.0') {
      this.#sendError(hasId ? message.id : null, -32600, 'Invalid Request');
      return;
    }
    if (!hasId) {
      this.#trackWork(this.#onNotification(message));
      return;
    }
    this.#trackWork(this.#onRequest(message));
  }

  /**
   * Keep a promise in the in-flight set so a normal stdin EOF can drain a
   * request that was buffered immediately before the stream ended.
   */
  #trackWork(promise) {
    this.#inFlight.add(promise);
    void promise.finally(() => {
      this.#inFlight.delete(promise);
    }).catch(() => {});
  }

  #onResponse(message) {
    const key = String(message.id);
    const deferred = this.#pending.get(key);
    if (deferred === undefined) return;
    this.#pending.delete(key);
    if (message.error !== undefined && message.error !== null) {
      const code = Number(message.error.code);
      deferred.reject(new AcpError(
        typeof message.error.message === 'string' ? message.error.message : 'ACP client request failed',
        Number.isFinite(code) ? code : -32000,
        message.error.data,
      ));
      return;
    }
    deferred.resolve(message.result);
  }

  async #onRequest(message) {
    let result;
    try {
      result = await this.#dispatch(message.method, message.params);
    } catch (error) {
      const normalized = normalizeError(error);
      this.#log?.event('acp.request-error', {
        method: message.method,
        code: normalized.code,
        message: normalized.message,
      });
      this.#sendError(message.id, normalized.code, normalized.message, normalized.data);
      return;
    }
    this.#sendResult(message.id, result);
  }

  async #onNotification(message) {
    try {
      if (message.method === 'session/cancel') {
        await this.#sessionCancel(message.params);
        return;
      }
      this.#log?.event('acp.unknown-notification', { method: message.method });
    } catch (error) {
      this.#log?.event('acp.notification-error', {
        method: message.method,
        message: messageOf(error),
      });
    }
  }

  async #dispatch(method, params = {}) {
    switch (method) {
      case 'initialize':
        return this.#initialize(params);
      case 'session/new':
        return this.#sessionNew(params);
      case 'session/load':
        return this.#sessionLoad(params, { replay: true });
      case 'session/resume':
        return this.#sessionLoad(params, { replay: false });
      case 'session/list':
        return this.#sessionList(params);
      case 'session/set_mode':
        return this.#sessionSetMode(params);
      case 'session/set_model':
        return this.#sessionSetModel(params);
      case 'session/prompt':
        return this.#sessionPrompt(params);
      case 'session/cancel':
        await this.#sessionCancel(params);
        return {};
      default:
        throw new AcpError(`unknown ACP method: ${method}`, -32601);
    }
  }

  #initialize(params) {
    const protocolVersion = negotiateProtocolVersion(params?.protocolVersion);
    this.#log?.event('acp.initialize', {
      protocolVersion,
      client: typeof params?.clientInfo?.name === 'string' ? params.clientInfo.name : null,
      clientVersion: typeof params?.clientInfo?.version === 'string' ? params.clientInfo.version : null,
    });
    return {
      protocolVersion,
      agentCapabilities: agentCapabilities(),
      agentInfo: {
        name: 'dsh-attach',
        title: 'DeepSeek Harness (dsh-attach)',
        version: VERSION,
      },
      authMethods: [],
    };
  }

  #warn(message, event = 'acp.warn', data = {}) {
    this.#stderr.write(`dsh-attach-acp: ${message}\n`);
    this.#log?.event(event, { message, ...data });
  }

  #warnMcpServers(params, sessionId) {
    const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    if (servers.length === 0) return 0;
    this.#warn(
      'client-supplied mcpServers are ignored; DSH uses Host-configured MCP servers',
      'acp.mcp-servers-ignored',
      { sessionId: sessionId ?? null, count: servers.length },
    );
    return servers.length;
  }

  async #newClient(kind) {
    let client;
    try {
      client = await this.#createClient({
        kind,
        options: this.#options,
        env: this.#env,
        stderr: this.#stderr,
      });
    } catch (error) {
      throw normalizeError(error);
    }
    if (client === null || typeof client !== 'object' || typeof client.request !== 'function') {
      throw new AcpError('the client factory returned no AttachClient', -32603);
    }
    return client;
  }

  async #controlClient() {
    if (this.#closed) throw new AcpError('the ACP server is shutting down', -32000);
    if (this.#control !== null) return this.#control;
    if (this.#controlPromise === null) {
      this.#controlPromise = this.#newClient('control').then((client) => {
        if (this.#closed) {
          // Shutdown began while the control connection was being established.
          this.#closeClient(client);
          throw new AcpError('the ACP server is shutting down', -32000);
        }
        this.#control = client;
        const onCatalogChanged = () => {
          this.#permissionCatalog = null;
        };
        this.#controlCloseListener = () => {
          if (this.#control === client) {
            this.#control = null;
            this.#controlCloseListener = null;
            this.#permissionCatalog = null;
          }
          client.off?.('permission-catalog-changed', onCatalogChanged);
        };
        client.on?.('permission-catalog-changed', onCatalogChanged);
        client.on?.('close', this.#controlCloseListener);
        return client;
      }).finally(() => {
        this.#controlPromise = null;
      });
    }
    return this.#controlPromise;
  }

  /** Read and cache the 0.3 permission preset catalog; an absent service yields []. */
  async #permissionOptions() {
    if (this.#permissionCatalog !== null) return this.#permissionCatalog;
    try {
      const control = await this.#controlClient();
      const value = await control.request('permission.catalog');
      const catalog = normalizePermissionCatalog(value?.catalog ?? null);
      this.#permissionCatalog = catalog;
      return catalog;
    } catch (error) {
      this.#log?.event('acp.permission-catalog-failed', {
        message: messageOf(error),
        code: typeof error?.code === 'string' ? error.code : null,
      });
      return normalizePermissionCatalog(null);
    }
  }

  #makeHandle(sessionId, client, { cwd = null } = {}) {
    const fallbackCwd = typeof this.#options.cwd === 'string' && this.#options.cwd !== ''
      ? this.#options.cwd
      : null;
    const handle = new SessionHandle(sessionId, client, {
      cwd: typeof cwd === 'string' && cwd !== '' ? cwd : fallbackCwd,
    });
    if (typeof client.on === 'function') {
      handle.listeners.frame = (message) => this.#onFrame(handle, message);
      handle.listeners.interactive = (message) => this.#onInteractive(handle, message);
      handle.listeners.interactiveClosed = (message) => this.#onInteractiveClosed(handle, message);
      handle.listeners.sessionError = (message) => this.#onSessionError(handle, message);
      handle.listeners.close = (error) => this.#onClose(handle, error);
      handle.listeners.protocolError = (error) => this.#onProtocolError(handle, error);
      client.on('frame', handle.listeners.frame);
      client.on('interactive', handle.listeners.interactive);
      client.on('interactive-closed', handle.listeners.interactiveClosed);
      client.on('session-error', handle.listeners.sessionError);
      client.on('close', handle.listeners.close);
      client.on('protocol-error', handle.listeners.protocolError);
    }
    return handle;
  }

  #disposeHandle(handle) {
    if (handle.disposed) return;
    handle.disposed = true;
    handle.closed = true;
    this.#pendingHandles.delete(handle);
    this.#failSnapshotWaiter(handle, new AcpError(
      `session ${handle.sessionId} closed before its snapshot arrived`,
      -32000,
    ));
    this.#settlePendingPermissionsExternally(handle);
    handle.closedRequests.clear();
    const client = handle.client;
    if (typeof client.off === 'function') {
      for (const [event, listener] of Object.entries({
        frame: handle.listeners.frame,
        interactive: handle.listeners.interactive,
        'interactive-closed': handle.listeners.interactiveClosed,
        'session-error': handle.listeners.sessionError,
        close: handle.listeners.close,
        'protocol-error': handle.listeners.protocolError,
      })) {
        if (typeof listener === 'function') client.off(event, listener);
      }
    }
    try {
      client.close?.();
    } catch {
      // Closing is best effort during shutdown.
    }
  }

  #applySnapshot(handle, frame) {
    const values = frame?.projections?.values ?? {};
    if (typeof frame?.header?.cwd === 'string' && frame.header.cwd !== '') {
      handle.cwd = frame.header.cwd;
    } else if (typeof values.workingDirectory === 'string' && values.workingDirectory !== '') {
      handle.cwd = values.workingDirectory;
    }
    const permission = values.permissions?.currentValue;
    if (typeof permission === 'string' && permission !== '') handle.currentPermission = permission;
    const selection = values.modelSelection?.lastUsed ?? values.modelSelection?.next ?? null;
    if (selection !== null && typeof selection === 'object'
      && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      handle.currentModel = `${selection.provider}/${selection.model}`;
    }
  }

  #sessionOpenParams(sessionId) {
    return {
      sessionId,
      ...(typeof this.#options.cacheRoot === 'string' && this.#options.cacheRoot !== ''
        ? { cacheRoot: this.#options.cacheRoot }
        : {}),
    };
  }

  /** Fail a pending `session.open` snapshot wait immediately. */
  #failSnapshotWaiter(handle, error) {
    const waiter = handle.snapshotWaiter;
    if (waiter === null || waiter === undefined) return;
    handle.snapshotWaiter = null;
    waiter.reject(error);
  }

  async #openSnapshot(handle) {
    const deferred = Promise.withResolvers();
    deferred.promise.catch(() => {});
    handle.snapshotWaiter = deferred;
    const timer = setTimeout(() => {
      deferred.reject(new AcpError('timed out waiting for the session snapshot', -32000));
    }, this.#snapshotTimeoutMs);
    timer.unref?.();
    try {
      const request = handle.client.request(
        'session.open',
        this.#sessionOpenParams(handle.sessionId),
        { timeoutMs: this.#snapshotTimeoutMs },
      );
      // If the connection closes while session.open is still in flight, the
      // waiter rejection must abort the load instead of waiting for the request
      // timeout. Attach the rejection handler now so a late request failure
      // cannot become unhandled.
      request.catch(() => {});
      let result = await Promise.race([
        request,
        deferred.promise.then(() => null),
      ]);
      if (result === null) result = await request;
      await deferred.promise;
      if (result?.applied === false) {
        throw new AcpError('the Host did not apply the session open', -32000);
      }
    } catch (error) {
      deferred.reject(error);
      throw normalizeError(error);
    } finally {
      clearTimeout(timer);
      if (handle.snapshotWaiter === deferred) handle.snapshotWaiter = null;
    }
  }

  async #applyOptions(handle) {
    const allowDirs = Array.isArray(this.#options.allowDirs) ? this.#options.allowDirs : [];
    if (allowDirs.length > 0) {
      for (const directory of allowDirs) {
        let value;
        try {
          value = await handle.client.request('sandbox.allowDir', { directory });
        } catch (error) {
          throw new AcpError(`cannot allow directory ${directory}: ${messageOf(error)}`, -32000);
        }
        if (value?.supported === false) {
          throw new AcpError(`this Host does not support allowDirs (sandbox.roots is unavailable): ${directory}`, -32000);
        }
        if (typeof value?.error === 'string' && value.error !== '') {
          throw new AcpError(`the Host rejected writable root ${directory} (${value.error})`, -32000);
        }
        const resolved = typeof value?.directory === 'string' && value.directory !== '' ? value.directory : directory;
        const pending = Array.isArray(value?.pending) && value.pending.includes(resolved);
        if (value?.registered === false && !pending) {
          throw new AcpError(`the Host did not register writable root ${directory}`, -32000);
        }
      }
    }
    if (this.#options.permission !== undefined) {
      try {
        const value = await handle.client.request('commands.execute', {
          line: `/permission ${this.#options.permission}`,
        });
        if (value?.executed === false) throw new Error('the Host did not run the command');
      } catch (error) {
        throw new AcpError(
          `cannot apply permission ${this.#options.permission}: ${messageOf(error)}`,
          -32000,
        );
      }
      handle.currentPermission = this.#options.permission;
    }
    if (this.#options.model !== undefined) {
      const selection = parseModelSelection(this.#options.model);
      if (selection === null) throw invalidParams('model must use the provider/model form');
      try {
        await handle.client.request('session.selectModelOnly', selection);
      } catch (error) {
        throw new AcpError(`cannot select model ${this.#options.model}: ${messageOf(error)}`, -32000);
      }
      handle.currentModel = `${selection.provider}/${selection.model}`;
    }
  }

  async #modelsState(handle) {
    let catalog;
    try {
      const control = await this.#controlClient();
      catalog = await control.request('model.catalog');
    } catch (error) {
      this.#log?.event('acp.model-catalog-failed', {
        message: messageOf(error),
        code: typeof error?.code === 'string' ? error.code : null,
      });
      return undefined;
    }
    return modelStateFromCatalog(catalog, handle.currentModel ?? this.#options.model);
  }

  async #sessionState(handle) {
    const catalog = await this.#permissionOptions();
    const modes = sessionModes(catalog.options, handle.currentPermission, this.#options.permission, catalog.defaultPreset);
    const models = await this.#modelsState(handle);
    return models === undefined ? { modes } : { modes, models };
  }

  async #sessionNew(params) {
    this.#warnMcpServers(params, null);
    const client = await this.#newClient('session');
    if (this.#closed) {
      this.#closeClient(client);
      throw new AcpError('the ACP server is shutting down', -32000);
    }
    let handle;
    try {
      const cwd = typeof params?.cwd === 'string' && params.cwd !== ''
        ? params.cwd
        : (typeof this.#options.cwd === 'string' && this.#options.cwd !== '' ? this.#options.cwd : undefined);
      const requestedTitle = typeof params?._meta?.title === 'string'
        ? params._meta.title.trim()
        : (typeof params?.title === 'string' ? params.title.trim() : '');
      const created = await client.request('session.create', cwd === undefined ? {} : { cwd });
      const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : '';
      if (sessionId === '') throw new AcpError('the Host created no session', -32000);
      handle = this.#makeHandle(sessionId, client, { cwd });
      this.#pendingHandles.add(handle);
      // A new Session is empty, so the initial snapshot is not needed before
      // returning; the follow stream delivers it once it arrives. `session/load`
      // and `session/resume` do wait for it because they replay its history.
      const opened = await client.request(
        'session.open',
        this.#sessionOpenParams(sessionId),
        { timeoutMs: this.#snapshotTimeoutMs },
      );
      if (opened?.applied === false) {
        throw new AcpError('the Host did not apply the session open', -32000);
      }
      await this.#applyOptions(handle);
      if (this.#closed) throw new AcpError('the ACP server is shutting down', -32000);
      if (handle.closed) throw new AcpError('the session connection closed while opening it', -32000);
      this.#installHandle(handle);
      if (requestedTitle !== '') {
        try {
          await client.request('session.rename', { sessionId, title: requestedTitle });
          handle.title = requestedTitle;
          this.#notifyUpdate(handle, { sessionUpdate: 'session_info_update', title: requestedTitle });
        } catch (error) {
          this.#warn(
            `cannot apply the client session title: ${messageOf(error)}`,
            'acp.session-title-failed',
            { sessionId },
          );
        }
      }
      this.#log?.event('acp.session-new', {
        sessionId,
        cwd: handle.cwd,
        mcpServers: Array.isArray(params?.mcpServers) ? params.mcpServers.length : 0,
      });
      return { sessionId, ...(await this.#sessionState(handle)) };
    } catch (error) {
      if (handle !== undefined) this.#disposeHandle(handle);
      else this.#closeClient(client);
      throw normalizeError(error);
    }
  }

  async #sessionLoad(params, { replay }) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    if (sessionId === '') throw invalidParams('sessionId is required');
    this.#warnMcpServers(params, sessionId);
    let handle = this.#sessions.get(sessionId);
    let owned = false;
    if (handle !== undefined && handle.closed) {
      this.#sessions.delete(sessionId);
      this.#disposeHandle(handle);
      handle = undefined;
    }
    if (handle !== undefined && handle.turn !== null) {
      throw new AcpError(`session ${sessionId} has an active turn`, -32000);
    }
    if (handle === undefined) {
      const client = await this.#newClient('session');
      if (this.#closed) {
        this.#closeClient(client);
        throw new AcpError('the ACP server is shutting down', -32000);
      }
      handle = this.#makeHandle(sessionId, client, { cwd: params?.cwd });
      this.#pendingHandles.add(handle);
      owned = true;
    }
    try {
      await this.#openSnapshot(handle);
      handle.title = titleFromRecords(handle.snapshot?.records);
      await this.#applyOptions(handle);
      if (this.#closed) throw new AcpError('the ACP server is shutting down', -32000);
      if (handle.closed) throw new AcpError('the session connection closed while opening it', -32000);
      this.#installHandle(handle);
      if (typeof handle.title === 'string' && handle.title !== '') {
        this.#notifyUpdate(handle, { sessionUpdate: 'session_info_update', title: handle.title });
      }
      if (replay) this.#replaySnapshot(handle);
      this.#log?.event(replay ? 'acp.session-load' : 'acp.session-resume', { sessionId });
      return await this.#sessionState(handle);
    } catch (error) {
      if (owned) this.#disposeHandle(handle);
      throw normalizeError(error);
    }
  }

  #replaySnapshot(handle) {
    const updates = sessionUpdatesFromSnapshot(handle.snapshot?.records, {
      cwd: handle.cwd,
      toolCalls: handle.toolCalls,
    });
    for (const update of updates) this.#notifyUpdate(handle, update);
  }

  async #sessionList(params) {
    const control = await this.#controlClient();
    let value;
    try {
      value = await control.request('session.list');
    } catch (error) {
      throw normalizeError(error);
    }
    const cwd = typeof params?.cwd === 'string' && params.cwd !== '' ? params.cwd : null;
    const sessions = (Array.isArray(value?.items) ? value.items : [])
      .filter((item) => item?.origin !== 'subagent')
      .filter((item) => cwd === null || item?.cwd === cwd)
      .sort((a, b) => Number(b?.updatedAt ?? 0) - Number(a?.updatedAt ?? 0))
      .map((item) => {
        const updatedAt = Number(item?.updatedAt);
        return {
          sessionId: String(item?.sessionId ?? ''),
          cwd: typeof item?.cwd === 'string' ? item.cwd : '',
          title: typeof item?.title === 'string' && item.title !== '' ? item.title : null,
          updatedAt: new Date(Number.isFinite(updatedAt) ? updatedAt : 0).toISOString(),
        };
      })
      .filter((item) => item.sessionId !== '');
    return { sessions };
  }

  #requireHandle(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    if (sessionId === '') throw invalidParams('sessionId is required');
    const handle = this.#sessions.get(sessionId);
    if (handle === undefined || handle.closed) {
      throw new AcpError(`session ${sessionId} is not open`, -32000);
    }
    return handle;
  }

  async #sessionSetMode(params) {
    const handle = this.#requireHandle(params);
    const modeId = typeof params?.modeId === 'string' ? params.modeId : '';
    const catalog = await this.#permissionOptions();
    if (catalog.options.length === 0) {
      throw invalidParams('this Host exposes no selectable permission presets');
    }
    if (!isPermissionPreset(catalog.options, modeId)) {
      throw invalidParams(`modeId must be one of ${permissionPresetValues(catalog.options).join(', ')}`);
    }
    try {
      const value = await handle.client.request('commands.execute', { line: `/permission ${modeId}` });
      if (value?.executed === false) throw new Error('the Host did not run the command');
    } catch (error) {
      throw new AcpError(`cannot set mode ${modeId}: ${messageOf(error)}`, -32000);
    }
    handle.currentPermission = modeId;
    this.#notifyUpdate(handle, { sessionUpdate: 'current_mode_update', currentModeId: modeId });
    return {};
  }

  async #sessionSetModel(params) {
    const handle = this.#requireHandle(params);
    const modelId = typeof params?.modelId === 'string' ? params.modelId : '';
    const selection = parseModelSelection(modelId);
    if (selection === null) throw invalidParams('modelId must use the provider/model form');
    try {
      await handle.client.request('session.selectModelOnly', selection);
    } catch (error) {
      throw new AcpError(`cannot select model ${modelId}: ${messageOf(error)}`, -32000);
    }
    handle.currentModel = `${selection.provider}/${selection.model}`;
    return {};
  }

  async #sessionPrompt(params) {
    const handle = this.#requireHandle(params);
    if (handle.turn !== null) {
      throw new AcpError(`a prompt is already running for session ${handle.sessionId}`, -32000);
    }
    const { text, images } = promptFromContent(params?.prompt);
    const turn = {
      handle,
      cancelled: false,
      settled: false,
      // After a cancel, ignore trailing frames from the old turn until this
      // turn visibly starts. With no pending cancel, a bare turn/end is valid.
      started: !handle.cancelledTurnPending,
      pendingEnd: null,
      ending: false,
      subagentSeq: 0,
      abortController: new AbortController(),
      done: Promise.withResolvers(),
    };
    turn.done.promise.catch(() => {});
    handle.turn = turn;
    this.#log?.event('acp.prompt-start', {
      sessionId: handle.sessionId,
      images: images.length,
      textLength: text.length,
    });
    try {
      await handle.client.request('session.prompt', {
        text,
        mode: 'queue',
        ...(images.length > 0 ? { images } : {}),
      });
    } catch (error) {
      if (!turn.settled) {
        turn.settled = true;
        handle.turn = null;
        turn.abortController.abort();
      }
      throw new AcpError(`cannot send the prompt: ${messageOf(error)}`, -32000);
    }
    const result = await turn.done.promise;
    this.#log?.event('acp.prompt-end', {
      sessionId: handle.sessionId,
      stopReason: result.stopReason,
    });
    return result;
  }

  async #sessionCancel(params) {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
    if (sessionId === '') return;
    const handle = this.#sessions.get(sessionId);
    if (handle === undefined) return;
    const turn = handle.turn;
    if (turn === null || turn.settled) return;
    this.#log?.event('acp.cancel', { sessionId });
    turn.cancelled = true;
    // The Host may still emit trailing frames and a delayed turn/end.
    handle.cancelledTurnPending = true;
    turn.abortController.abort();
    void handle.client.request('session.cancel').catch((error) => {
      this.#log?.event('acp.cancel-failed', { sessionId, message: messageOf(error) });
    });
    this.#finishTurn(turn, { reason: { kind: 'cancelled' } });
  }

  #finishTurn(turn, data = {}) {
    const handle = turn.handle;
    if (turn.settled || handle.turn !== turn) return;
    turn.settled = true;
    handle.turn = null;
    turn.abortController.abort();
    this.#rejectPendingPermissions(handle, new AcpError(
      'the turn ended before the permission request was answered',
      -32000,
    ));
    const reason = typeof data?.reason?.kind === 'string' ? data.reason.kind : '';
    if (turn.cancelled || reason === 'cancelled' || reason === 'canceled') {
      turn.done.resolve({ stopReason: 'cancelled' });
      return;
    }
    const failure = turnFailure(data);
    if (failure !== null) {
      const message = failureText(failure) || 'the turn failed';
      this.#warn(message, 'acp.turn-failed', { sessionId: handle.sessionId, reason });
      turn.done.reject(new AcpError(message, -32000, failure));
      return;
    }
    const stopReason = ['max-tokens', 'max_tokens', 'length', 'max-output-tokens'].includes(reason)
      ? 'max_tokens'
      : 'end_turn';
    turn.done.resolve({ stopReason });
  }

  #rejectTurn(handle, error) {
    const turn = handle.turn;
    if (turn === null || turn.settled) return;
    turn.settled = true;
    handle.turn = null;
    turn.abortController.abort();
    this.#failSnapshotWaiter(handle, error);
    this.#rejectPendingPermissions(handle, error);
    turn.done.reject(error);
  }

  /**
   * Reject outstanding ACP permission dialogs when their turn ends, so the
   * interactive chain stays live and the Host receives a rejection.
   */
  #rejectPendingPermissions(handle, error) {
    for (const pending of handle.pendingPermissions.values()) {
      const deferred = this.#pending.get(pending.id);
      if (deferred === undefined) continue;
      this.#pending.delete(pending.id);
      deferred.reject(error);
    }
    handle.pendingPermissions.clear();
  }

  /**
   * Settle outstanding dialogs without responding to the Host. Used when the
   * Host already closed the interaction (first-win/Web/timeout) or when the
   * session connection is going away.
   */
  #settlePendingPermissionsExternally(handle) {
    for (const pending of handle.pendingPermissions.values()) {
      this.#settleServerRequest(pending.id, PERMISSION_SETTLED_EXTERNALLY);
    }
    handle.pendingPermissions.clear();
  }

  /** Install a handle, disposing any different handle it replaces. */
  #installHandle(handle) {
    this.#pendingHandles.delete(handle);
    const existing = this.#sessions.get(handle.sessionId);
    if (existing !== undefined && existing !== handle) this.#disposeHandle(existing);
    this.#sessions.set(handle.sessionId, handle);
  }

  #onFrame(handle, message) {
    if (message?.sessionId !== undefined && message.sessionId !== handle.sessionId) return;
    const frame = message?.frame
      ?? (message?.snapshot !== null && typeof message?.snapshot === 'object' ? message.snapshot : null);
    if (frame === null || typeof frame !== 'object') return;
    if (frame.type === 'snapshot') {
      handle.snapshot = frame;
      this.#applySnapshot(handle, frame);
      const waiter = handle.snapshotWaiter;
      handle.snapshotWaiter = null;
      waiter?.resolve(frame);
      return;
    }
    const turn = handle.turn;
    if (frame.type === 'assistant-stream' || frame.type === 'assistant_stream') {
      if (turn === null || turn.settled || !turn.started) return;
      const inner = frame.frame !== null && typeof frame.frame === 'object' ? frame.frame : frame;
      const chunk = inner.chunk !== null && typeof inner.chunk === 'object' ? inner.chunk : inner;
      if (chunk === null || typeof chunk !== 'object') return;
      const text = typeof chunk.text === 'string' ? chunk.text : '';
      if (text === '') return;
      if (chunk.type === 'text-delta') {
        this.#notifyUpdate(handle, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        });
      } else if (chunk.type === 'reasoning-delta') {
        this.#notifyUpdate(handle, {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text },
        });
      }
      return;
    }
    if (frame.type !== 'event') return;
    const event = frame.event;
    if (event === null || typeof event !== 'object') return;
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return;
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {};
    switch (event.type) {
      case 'tool/call': {
        if (turn !== null && !turn.started) return;
        const callId = typeof data.callId === 'string' ? data.callId : '';
        if (callId === '') return;
        rememberToolCall(handle.toolCalls, callId, {
          name: typeof data.name === 'string' ? data.name : 'tool',
          arguments: data.arguments,
        });
        if (turn !== null && !turn.settled) {
          const update = toolCallUpdateOf(data, { cwd: handle.cwd, toolCalls: handle.toolCalls });
          if (update !== null) this.#notifyUpdate(handle, update);
        }
        return;
      }
      case 'tool/result': {
        if (turn === null || turn.settled || !turn.started) return;
        const update = toolResultUpdateOf(data, handle.toolCalls);
        if (update !== null) this.#notifyUpdate(handle, update);
        return;
      }
      case 'session/title': {
        const title = typeof data.title === 'string' ? data.title.trim() : '';
        if (title === '' || title === handle.title) return;
        handle.title = title;
        this.#notifyUpdate(handle, { sessionUpdate: 'session_info_update', title });
        return;
      }
      case 'user/message':
        if (turn !== null && !turn.started) {
          turn.started = true;
          handle.cancelledTurnPending = false;
        }
        return;
      case 'turn/start':
        if (turn !== null) {
          if (!turn.started) {
            turn.started = true;
            handle.cancelledTurnPending = false;
          }
          if (turn.pendingEnd !== null) {
            // A parent follow-up turn supersedes the turn/end we were waiting on
            // for background subagents; cancel that wait and wait for this turn.
            turn.pendingEnd = null;
            turn.ending = false;
            turn.subagentSeq += 1;
          }
        }
        return;
      case 'turn/end':
        if (turn === null) return;
        if (!turn.started) {
          // A delayed turn/end from a cancelled turn must not kill the new one.
          this.#log?.event('acp.ignored-stale-turn-end', {
            sessionId: handle.sessionId,
            reason: typeof data?.reason?.kind === 'string' ? data.reason.kind : null,
          });
          return;
        }
        // A live turn belongs to this prompt: complete it even when the Host
        // sent no preceding turn/start (blank or replayed turns).
        void this.#handleTurnEnd(turn, data);
        return;
      default:
        return;
    }
  }

  async #handleTurnEnd(turn, data) {
    const handle = turn.handle;
    if (turn.settled || handle.turn !== turn || turn.ending || !turn.started) return;
    turn.ending = true;
    turn.pendingEnd = data;
    const seq = ++turn.subagentSeq;
    const reason = typeof data?.reason?.kind === 'string' ? data.reason.kind : '';
    const failed = turnFailure(data) !== null;
    if (turn.cancelled || reason === 'cancelled' || reason === 'canceled' || failed) {
      this.#finishTurn(turn, data);
      return;
    }
    if (this.#options.waitSubagents === false || hostSupports(handle.client, 'subagent.summary') !== true) {
      this.#finishTurn(turn, data);
      return;
    }
    await this.#waitForSubagents(turn, seq);
  }

  async #runningSubagents(turn) {
    const signal = turn.abortController.signal;
    if (signal.aborted) return 0;
    let onAbort = null;
    const aborted = new Promise((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const request = turn.handle.client.request(
        'subagent.summary',
        { sessionId: turn.handle.sessionId },
        { timeoutMs: 10_000 },
      );
      const value = await Promise.race([request, aborted]);
      if (value === null) return 0;
      const count = Number(value?.running);
      return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
    } catch {
      return 0;
    } finally {
      if (onAbort !== null) signal.removeEventListener('abort', onAbort);
    }
  }

  async #waitForSubagents(turn, seq) {
    const handle = turn.handle;
    const isCurrent = () => !turn.settled
      && handle.turn === turn
      && !turn.cancelled
      && turn.ending === true
      && turn.pendingEnd !== null
      && turn.subagentSeq === seq;
    const initial = await this.#runningSubagents(turn);
    if (!isCurrent()) return;
    if (initial === 0) {
      this.#finishTurn(turn, turn.pendingEnd ?? {});
      return;
    }
    this.#warn(
      `waiting for ${initial} running subagent${initial === 1 ? '' : 's'} to finish`,
      'acp.waiting-for-subagents',
      { sessionId: handle.sessionId, running: initial },
    );
    while (isCurrent()) {
      await this.#sleep(this.#subagentPollMs, turn);
      if (!isCurrent()) return;
      const running = await this.#runningSubagents(turn);
      if (!isCurrent()) return;
      if (running > 0) continue;
      if (this.#subagentGraceMs > 0) {
        await this.#sleep(this.#subagentGraceMs, turn);
        if (!isCurrent()) return;
      }
      const recheck = await this.#runningSubagents(turn);
      if (!isCurrent()) return;
      if (recheck > 0) continue;
      this.#finishTurn(turn, turn.pendingEnd ?? {});
      return;
    }
  }

  #sleep(ms, turn) {
    if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
    const signal = turn.abortController.signal;
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      signal.addEventListener('abort', done, { once: true });
    });
  }

  #onInteractive(handle, message) {
    if (message?.sessionId !== undefined && message.sessionId !== handle.sessionId) return;
    handle.interactiveChain = handle.interactiveChain
      .then(() => this.#answerInteractive(handle, message))
      .catch((error) => {
        this.#log?.event('acp.interaction-failed', {
          sessionId: handle.sessionId,
          message: messageOf(error),
        });
      });
  }

  /**
   * The Host settled an approval/question elsewhere (first-win, Web, timeout).
   * Settle the matching ACP dialog without echoing an answer back to the Host.
   */
  #onInteractiveClosed(handle, message) {
    if (message?.sessionId !== undefined && message.sessionId !== handle.sessionId) return;
    const requestId = typeof message?.requestId === 'string' ? message.requestId : '';
    if (requestId === '') return;
    const pending = handle.pendingPermissions.get(requestId);
    const settled = pending === undefined
      ? false
      : this.#settleServerRequest(pending.id, PERMISSION_SETTLED_EXTERNALLY);
    if (pending !== undefined) handle.pendingPermissions.delete(requestId);
    if (!settled) {
      // The close can race a queued interactive message (or a dialog the ACP
      // client just answered). Remember it so #answerInteractive never mirrors
      // a stale rule or answers an interaction the Host already settled.
      handle.closedRequests.add(requestId);
      while (handle.closedRequests.size > MAX_CLOSED_INTERACTIONS) {
        const oldest = handle.closedRequests.values().next().value;
        if (oldest === undefined) break;
        handle.closedRequests.delete(oldest);
      }
    }
    this.#log?.event('acp.permission-settled-externally', {
      sessionId: handle.sessionId,
      requestId,
      winner: typeof message?.winner === 'string' ? message.winner : null,
      outcome: typeof message?.outcome === 'string' ? message.outcome : null,
    });
  }

  /** Resolve one server-to-client request and forget it. */
  #settleServerRequest(id, value) {
    const deferred = this.#pending.get(id);
    if (deferred === undefined) return false;
    this.#pending.delete(id);
    deferred.resolve(value);
    return true;
  }

  async #answerInteractive(handle, message) {
    const requestId = typeof message?.requestId === 'string' ? message.requestId : '';
    if (requestId === '') return;
    if (handle.closed || this.#closed) return;
    if (handle.closedRequests.delete(requestId)) {
      this.#log?.event('acp.permission-already-settled', {
        sessionId: handle.sessionId,
        requestId,
      });
      return;
    }
    if (message?.type === 'question') {
      try {
        await handle.client.request('question.cancel', { requestId });
        this.#log?.event('acp.question-cancelled', { sessionId: handle.sessionId, requestId });
      } catch (error) {
        this.#log?.event('acp.question-cancel-failed', {
          sessionId: handle.sessionId,
          requestId,
          message: messageOf(error),
        });
      }
      return;
    }
    // AttachClient advertises `interactive.ack`; the Host uses it to tell a
    // visible panel from a client that is merely connected. Best effort for
    // older Hosts.
    try {
      await handle.client.request('interactive.ack', { requestId }, { timeoutMs: 2_000 });
    } catch {
      // An older Host does not understand interactive.ack.
    }
    if (handle.closed || handle.closedRequests.delete(requestId) || this.#closed) {
      this.#log?.event('acp.permission-already-settled', {
        sessionId: handle.sessionId,
        requestId,
      });
      return;
    }
    const requestedSandbox = requestedSandboxOf(message, handle.toolCalls);
    const toolCall = permissionToolCallOf(message, {
      cwd: handle.cwd,
      toolCalls: handle.toolCalls,
    });
    const permission = this.#request('session/request_permission', {
      sessionId: handle.sessionId,
      toolCall,
      options: permissionOptionsFor(requestedSandbox),
    });
    handle.pendingPermissions.set(requestId, { id: permission.id });
    let response;
    try {
      response = await permission.promise;
    } catch (error) {
      this.#log?.event('acp.permission-request-failed', {
        sessionId: handle.sessionId,
        requestId,
        message: messageOf(error),
      });
      await this.#respondApproval(handle, requestId, 'rejected');
      return;
    } finally {
      const pending = handle.pendingPermissions.get(requestId);
      if (pending !== undefined && pending.id === permission.id) {
        handle.pendingPermissions.delete(requestId);
      }
    }
    if (handle.closedRequests.delete(requestId)) {
      this.#log?.event('acp.permission-already-settled', {
        sessionId: handle.sessionId,
        requestId,
      });
      return;
    }
    if (response === PERMISSION_SETTLED_EXTERNALLY) {
      // The Host settled this interaction elsewhere (first-win/Web/timeout);
      // never mirror a rule or answer a closed approval.
      return;
    }
    const outcome = permissionOutcomeOf(response);
    let mirrored = false;
    if (outcome === 'allow_always' && requestedSandbox === 'danger-full-access') {
      this.#log?.event('acp.danger-allow-always-ignored', {
        sessionId: handle.sessionId,
        requestId,
      });
    } else if (outcome === 'allow_always') {
      const rule = this.#sessionRuleFor(handle, message);
      if (rule !== null && hostSupports(handle.client, 'approval.session-allow') !== false) {
        try {
          await handle.client.request('approval.allowSession', { rule });
          mirrored = true;
        } catch (error) {
          this.#log?.event('acp.session-allow-failed', {
            sessionId: handle.sessionId,
            requestId,
            message: messageOf(error),
          });
        }
      }
    }
    const dshOutcome = outcome === 'allow_once' || outcome === 'allow_always'
      ? 'allowed-once'
      : 'rejected';
    await this.#respondApproval(handle, requestId, dshOutcome);
    this.#log?.event('acp.permission-answered', {
      sessionId: handle.sessionId,
      requestId,
      outcome,
      mirrored,
    });
  }

  #sessionRuleFor(handle, message) {
    const known = typeof message?.callId === 'string' ? handle.toolCalls.get(message.callId) : undefined;
    const args = toolArguments(known?.arguments) ?? toolArguments(message?.arguments) ?? {};
    const toolName = typeof message?.toolName === 'string' && message.toolName !== ''
      ? message.toolName
      : (typeof known?.name === 'string' ? known.name : '');
    if (toolName === '') return null;
    try {
      return normalizeSessionRule(sessionRuleFrom({
        toolName,
        cwd: handle.cwd,
        arguments: args,
        requestedSandbox: requestedSandboxOf(message, handle.toolCalls),
      }));
    } catch {
      return null;
    }
  }

  async #respondApproval(handle, requestId, outcome) {
    try {
      await handle.client.request('approval.respond', { requestId, outcome });
    } catch (error) {
      this.#log?.event('acp.permission-respond-failed', {
        sessionId: handle.sessionId,
        requestId,
        outcome,
        message: messageOf(error),
      });
    }
  }

  #onSessionError(handle, message) {
    if (message?.sessionId !== undefined && message.sessionId !== handle.sessionId) return;
    const error = new AcpError(
      typeof message?.error?.message === 'string' ? message.error.message : 'the DSH session failed',
      -32000,
      typeof message?.error?.code === 'string' ? { code: message.error.code } : undefined,
    );
    this.#log?.event('acp.session-error', {
      sessionId: handle.sessionId,
      message: error.message,
      code: message?.error?.code ?? null,
    });
    this.#failSnapshotWaiter(handle, error);
    this.#rejectTurn(handle, error);
  }

  #onClose(handle, error) {
    if (handle.closed) return;
    handle.closed = true;
    const detail = error instanceof Error ? `: ${error.message}` : '';
    const closedError = new AcpError(
      `Host connection closed for session ${handle.sessionId}${detail}`,
      -32000,
    );
    this.#log?.event('acp.session-closed', { sessionId: handle.sessionId });
    // A pending session/load or an approval dialog must fail immediately, not
    // wait for the snapshot timeout or a human answer that can never arrive.
    this.#failSnapshotWaiter(handle, closedError);
    this.#settlePendingPermissionsExternally(handle);
    this.#rejectTurn(handle, closedError);
    if (this.#sessions.get(handle.sessionId) === handle) this.#sessions.delete(handle.sessionId);
    this.#disposeHandle(handle);
  }

  #onProtocolError(handle, error) {
    const normalized = error instanceof Error ? error : new Error(String(error));
    const protocolError = new AcpError(`Host protocol error: ${normalized.message}`, -32000);
    this.#log?.event('acp.protocol-error', {
      sessionId: handle.sessionId,
      message: normalized.message,
    });
    this.#failSnapshotWaiter(handle, protocolError);
    this.#rejectTurn(handle, protocolError);
  }

  #request(method, params) {
    const id = `acp-${this.#nextId++}`;
    if (this.#closed) {
      return { id, promise: Promise.reject(new AcpError('the ACP connection is closed', -32000)) };
    }
    const deferred = Promise.withResolvers();
    deferred.promise.catch(() => {});
    this.#pending.set(id, deferred);
    this.#write({ jsonrpc: '2.0', id, method, params });
    return { id, promise: deferred.promise };
  }

  #notifyUpdate(handle, update) {
    this.#notify('session/update', { sessionId: handle.sessionId, update });
  }

  #notify(method, params) {
    this.#write({ jsonrpc: '2.0', method, params });
  }

  #sendResult(id, result) {
    this.#write({ jsonrpc: '2.0', id, result: result ?? {} });
  }

  #sendError(id, code, message, data = undefined) {
    this.#write({
      jsonrpc: '2.0',
      id: id ?? null,
      error: {
        code: Number.isFinite(Number(code)) ? Number(code) : -32603,
        message: String(message ?? 'Internal error'),
        ...(data === undefined ? {} : { data }),
      },
    });
  }

  #canCoalesceChunk(prev, next) {
    if (prev?.method !== 'session/update' || next?.method !== 'session/update') return false;
    if (prev?.params?.sessionId !== next?.params?.sessionId) return false;
    const prevUpdate = prev?.params?.update;
    const nextUpdate = next?.params?.update;
    if (prevUpdate?.sessionUpdate !== nextUpdate?.sessionUpdate) return false;
    if (prevUpdate?.sessionUpdate !== 'agent_message_chunk' && prevUpdate?.sessionUpdate !== 'agent_thought_chunk') {
      return false;
    }
    return prevUpdate?.content?.type === 'text'
      && nextUpdate?.content?.type === 'text'
      && typeof prevUpdate?.content?.text === 'string'
      && typeof nextUpdate?.content?.text === 'string';
  }

  #write(frame) {
    if (this.#closed) return;
    if (this.#stdout === null || typeof this.#stdout.write !== 'function') return;
    if (this.#stdout.destroyed === true || this.#stdout.writableEnded === true) return;
    if (this.#draining) {
      const tail = this.#outQueue.at(-1);
      if (this.#canCoalesceChunk(tail, frame)) {
        tail.params.update.content.text += frame.params.update.content.text;
      } else {
        this.#outQueue.push(frame);
      }
      return;
    }
    this.#writeNow(frame);
  }

  #writeNow(frame) {
    try {
      const ok = this.#stdout.write(`${JSON.stringify(frame)}\n`);
      if (ok === false && typeof this.#stdout.once === 'function') {
        this.#draining = true;
        if (this.#onDrain === null) {
          this.#onDrain = () => {
            this.#onDrain = null;
            this.#drainOutbound();
          };
          this.#stdout.once('drain', this.#onDrain);
        }
      }
    } catch (error) {
      this.#log?.event('acp.write-failed', { message: messageOf(error) });
    }
  }

  #drainOutbound() {
    this.#draining = false;
    if (this.#closed || this.#stdout === null || this.#stdout.destroyed === true || this.#stdout.writableEnded === true) {
      this.#outQueue.length = 0;
      return;
    }
    while (this.#outQueue.length > 0 && !this.#draining && !this.#closed) {
      const next = this.#outQueue.shift();
      this.#writeNow(next);
    }
  }

  #closeClient(client) {
    try {
      client.close?.();
    } catch {
      // Closing is best effort.
    }
  }

  async #shutdown() {
    if (this.#shutdownDone) return;
    this.#shutdownDone = true;
    this.#log?.event('acp.shutdown', {
      reason: this.#stopReason,
      sessions: this.#sessions.size,
    });
    if (this.#stopReason === 'stdin-end' && this.#inFlight.size > 0) {
      // A request decoded immediately before EOF is still allowed to write its
      // JSON-RPC response. Bound the drain so a long prompt cannot pin exit.
      let timer;
      await Promise.race([
        Promise.allSettled([...this.#inFlight]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, STDIN_EOF_DRAIN_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    this.#closed = true;
    this.#outQueue.length = 0;
    this.#draining = false;
    if (this.#onDrain !== null) {
      this.#stdout?.off?.('drain', this.#onDrain);
      this.#onDrain = null;
    }
    // Settle permission dialogs without answering a Host that is going away.
    // #disposeHandle runs the same cleanup for handles closed below.
    for (const handle of [...this.#pendingHandles, ...this.#sessions.values()]) {
      this.#settlePendingPermissionsExternally(handle);
    }
    // Handles that were still being created/loaded are not in #sessions yet;
    // close them now so a shutdown race cannot leak their sockets.
    for (const handle of [...this.#pendingHandles]) this.#disposeHandle(handle);
    this.#pendingHandles.clear();
    for (const deferred of this.#pending.values()) {
      deferred.reject(new AcpError('the ACP server is shutting down', -32000));
    }
    this.#pending.clear();
    const shutdownError = new AcpError('the ACP server is shutting down', -32000);
    for (const handle of this.#sessions.values()) {
      this.#failSnapshotWaiter(handle, shutdownError);
      this.#rejectTurn(handle, shutdownError);
    }
    const handles = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.allSettled(handles.map(async (handle) => {
      try {
        await handle.client.request('session.close', {}, { timeoutMs: 2_000 });
      } catch {
        // The Host may already be gone; local cleanup still runs.
      }
      this.#disposeHandle(handle);
    }));
    if (this.#control !== null) {
      if (this.#controlCloseListener !== null && typeof this.#control.off === 'function') {
        this.#control.off('close', this.#controlCloseListener);
      }
      this.#controlCloseListener = null;
      this.#closeClient(this.#control);
      this.#control = null;
    }
    this.#removeInput();
  }
}

async function defaultCreateClient({ options, env, stderr }) {
  const client = new AttachClient();
  return connectAcpClient(client, options, { env, stderr });
}

/**
 * Construct and run an ACP server. Resolves when stdin closes or a signal
 * arrives; the returned code is currently always 0.
 *
 * @param {Record<string, any>} options - normalized adapter options
 * @param {{stdin?: object, stdout?: {write: Function}, stderr?: {write: Function},
 *   env?: NodeJS.ProcessEnv, log?: {event: Function, path?: string|null}|null,
 *   createClient?: Function, snapshotTimeoutMs?: number, subagentPollMs?: number,
 *   subagentGraceMs?: number, maxLineBytes?: number, installSignals?: boolean}} [io]
 * @returns {Promise<number>}
 */
export async function runAcp(options = {}, {
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  log = undefined,
  createClient = undefined,
  snapshotTimeoutMs = DEFAULT_SNAPSHOT_TIMEOUT_MS,
  subagentPollMs = DEFAULT_SUBAGENT_POLL_MS,
  subagentGraceMs = DEFAULT_SUBAGENT_GRACE_MS,
  maxLineBytes = MAX_ACP_LINE_BYTES,
  installSignals = undefined,
} = {}) {
  const clientLog = log !== undefined
    ? log
    : new ClientLog(options.logPath === 'off'
      ? null
      : (typeof options.logPath === 'string' && options.logPath !== '' ? options.logPath : resolveLogPath(env)));
  const server = new AcpServer({
    options,
    env,
    stdin,
    stdout,
    stderr,
    log: clientLog,
    createClient,
    snapshotTimeoutMs,
    subagentPollMs,
    subagentGraceMs,
    maxLineBytes,
    installSignals,
  });
  return server.run();
}

/**
 * Standalone `dsh-attach-acp` entry point.
 *
 * @param {string[]} argv
 * @param {{stdin?: object, stdout?: {write: Function}, stderr?: {write: Function},
 *   env?: NodeJS.ProcessEnv, log?: {event: Function, path?: string|null}|null,
 *   createClient?: Function}} [io]
 * @returns {Promise<number>}
 */
export async function runAcpCli(argv = [], io = {}) {
  const stderr = io.stderr ?? process.stderr;
  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  let options;
  try {
    options = parseAcpArgs(argv, env);
  } catch (error) {
    stderr.write(`dsh-attach-acp: ${messageOf(error)}\n`);
    return 2;
  }
  if (options.help === true) {
    stdout.write(ACP_HELP);
    return 0;
  }
  if (options.version === true) {
    stdout.write(`dsh-attach-acp ${VERSION}\n`);
    return 0;
  }
  return runAcp(options, io);
}

/**
 * Binary entry point: run the adapter and set `process.exitCode`.
 *
 * @param {string[]} argv
 * @param {Parameters<typeof runAcpCli>[1]} [io]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), io = {}) {
  const stderr = io.stderr ?? process.stderr;
  let code = 1;
  try {
    code = await runAcpCli(argv, io);
  } catch (error) {
    stderr.write(`dsh-attach-acp: ${messageOf(error)}\n`);
    code = 1;
  }
  process.exitCode = code;
  return code;
}
