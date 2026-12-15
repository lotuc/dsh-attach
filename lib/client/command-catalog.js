/**
 * Slash-command catalog for the attach client.
 *
 * Local commands are handled by the TUI itself. Host commands are discovered
 * from `ctx.commands` and executed by the Host, so their effects stay inside
 * the running Harness rather than becoming model prompts.
 *
 * The catalog derives completion items from LOCAL_COMMAND_REGISTRY (one
 * entry per command with its handler): grouped commands complete their
 * subcommands, `/session resume` completes Session titles/ids, and `/model`
 * completes provider/model pairs.
 */

import { sanitizeText, oneLine } from './transcript.js';
import { PERMISSION_PRESETS } from './permission-presets.js';
import { DETAIL_LEVELS } from './detail-level.js';
import { LOCAL_COMMAND_REGISTRY, subcommandEntry } from './local-commands.js';

function matches(haystack, needle) {
  return needle === '' || haystack.toLowerCase().includes(needle);
}

/**
 * Split a `[a|b [c]|...]` argument hint into its top-level alternatives.
 * Nested placeholders such as `new [cwd] [--preset <id>]` stay intact.
 *
 * @param {string} hint
 * @returns {string[]|null} null when the hint is not a bracket list
 */
export function hintAlternatives(hint) {
  const text = String(hint ?? '').trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return null;
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of text.slice(1, -1)) {
    if (char === '[') depth += 1;
    if (char === ']') depth -= 1;
    if (char === '|' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current.trim());
  return parts;
}

/** Explicit descriptions for Host subcommands whose hints are terse. */
const HOST_ARGUMENT_DESCRIPTIONS = Object.freeze({
  goal: {
    clear: 'Clear the current goal',
    complete: 'Mark the current goal complete',
    edit: 'Replace the goal objective',
    pause: 'Pause the current goal',
    resume: 'Resume a paused goal',
  },
  plan: {
    off: 'Leave plan mode',
    message: 'Enter plan mode for the next message',
  },
});

/** Values that are not expressible as `[a|b]` alternatives in the Host hint. */
const HOST_ARGUMENT_VALUES = Object.freeze({
  permission: PERMISSION_PRESETS,
});

/**
 * Build argument completions from a Host command's bracket alternatives.
 * A bare `<placeholder>` is free text and does not become a selectable item.
 */
export function hostArgumentCompletions(command, prefix = '') {
  const text = String(prefix ?? '').trimStart();
  if (text.includes(' ')) return [];
  const explicit = HOST_ARGUMENT_VALUES[command.name];
  if (explicit !== undefined) {
    return explicit
      .filter((item) => text === '' || item.label.toLowerCase().startsWith(text.toLowerCase()))
      .slice(0, 20);
  }
  const hint = typeof command?.argumentHint === 'string' ? command.argumentHint.trim() : '';
  if (!hint.startsWith('[') || !hint.endsWith(']')) return [];
  const descriptions = HOST_ARGUMENT_DESCRIPTIONS[command.name] ?? {};
  return hint
    .slice(1, -1)
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part !== '' && !part.startsWith('<'))
    .map((part) => {
      const [word, ...rest] = part.split(/\s+/u);
      const value = rest.length === 0 ? word : `${word} `;
      return {
        value,
        label: part,
        description: descriptions[word] ?? '',
      };
    })
    .filter((item) => text === '' || item.label.toLowerCase().startsWith(text.toLowerCase()))
    .slice(0, 20);
}

/**
 * Build pi-tui SlashCommand items for the local command set.
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @returns {Array<object>}
 */
export function localCommandItems(client, { sessionId = null } = {}) {
  return Object.values(LOCAL_COMMAND_REGISTRY)
    .filter((command) => command.visible !== false)
    .map((command) => ({
      name: command.name,
      description: command.description,
      ...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
      ...argumentCompletion(command, client, { sessionId }),
    }));
}

/** Attach the completion source a registry entry declares, if any. */
function argumentCompletion(command, client, { sessionId }) {
  if (command.subcommands !== undefined) {
    return { getArgumentCompletions: (prefix) => groupedCompletions(command.name, prefix, client, { sessionId }) };
  }
  if (command.completion !== undefined) {
    return { getArgumentCompletions: (prefix) => resolveCompletion(command.completion, prefix, client, { sessionId }) };
  }
  return {};
}

/** Resolve one declarative completion kind from the registry. */
async function resolveCompletion(spec, prefix, client, { sessionId = null } = {}) {
  switch (spec?.kind) {
    case 'session-id': return sessionIdCompletions(spec, prefix, client);
    case 'preset-id': return presetIdCompletions(spec, prefix, client);
    case 'job-id': return jobIdCompletions(spec, prefix, client);
    case 'subagent-id': return subagentIdCompletions(spec, prefix, client, sessionId);
    case 'skill-name': return skillNameCompletions(spec, prefix, client);
    case 'static': return staticCompletions(spec, prefix);
    case 'model': return modelCompletions(client, prefix);
    case 'detail-level': return detailCompletions(prefix);
    case 'permission-preset': return permissionCompletions(prefix);
    default: return [];
  }
}

async function sessionIdCompletions(spec, prefix, client) {
  const items = await sessionTargetCompletions(client, prefix, { archived: spec.archived ?? 'all' });
  if (spec.valuePrefix === undefined) return items;
  return items.map((item) => ({
    value: `${spec.valuePrefix} ${item.value}`,
    label: `${spec.valuePrefix} ${item.label}`,
    description: item.description,
  }));
}

const REGEXP_SPECIALS = /[.*+?^${}()|[\]\\]/gu;

async function presetIdCompletions(spec, prefix, client) {
  let needle = String(prefix ?? '').trim();
  if (spec.flag !== undefined && needle !== '') {
    const pattern = new RegExp(`^${spec.flag.replace(REGEXP_SPECIALS, '\\$&')}(?:=|\\s+)?(.*)$`, 'u');
    const match = pattern.exec(needle);
    if (match === null) return [];
    needle = match[1];
  }
  return presetCompletions(client, needle, { subcommand: spec.valuePrefix });
}

async function jobIdCompletions(spec, prefix, client) {
  try {
    const value = await client.request('job.list');
    const needle = String(prefix ?? '').trim().toLowerCase();
    return (Array.isArray(value?.jobs) ? value.jobs : [])
      .filter((job) => {
        const id = String(job?.id ?? '');
        return id !== '' && (needle === '' || `${id} ${job.label ?? ''}`.toLowerCase().includes(needle));
      })
      .slice(0, 30)
      .map((job) => ({
        value: `${spec.valuePrefix} ${String(job.id)}`,
        label: `${spec.valuePrefix} ${String(job.id)}`,
        description: `${job.kind ?? 'job'} · ${job.status ?? 'unknown'}${typeof job.label === 'string' && job.label !== '' ? ` · ${oneLine(job.label, 60)}` : ''}`,
      }));
  } catch {
    return [];
  }
}

/** Subcommand completion items derived from the registry entry's subcommands. */
function groupCompletionItems(name) {
  const entry = LOCAL_COMMAND_REGISTRY[name];
  return Object.values(entry?.subcommands ?? {}).map((sub) => ({
    value: `${sub.name}${sub.argumentHint !== undefined && sub.argumentHint !== '' ? ' ' : ''}`,
    label: sub.argumentHint !== undefined && sub.argumentHint !== '' ? `${sub.name} ${sub.argumentHint}` : sub.name,
    description: sub.description,
  }));
}

/**
 * Argument completions for grouped local commands such as `/job output <id>`.
 * The second token resolves through the registry entry's subcommands, so each
 * subcommand owns its own completion spec.
 *
 * @param {string} name
 * @param {string} argumentText
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @returns {Promise<Array<{value: string, label: string, description: string}>>}
 */
export async function groupedCompletions(name, argumentText, client, { sessionId = null } = {}) {
  const entry = LOCAL_COMMAND_REGISTRY[name];
  const commands = groupCompletionItems(name);
  if (commands.length === 0) return [];
  const text = String(argumentText ?? '');
  const trimmed = text.trimStart();
  const firstSpace = trimmed.search(/\s/u);
  if (firstSpace < 0) {
    const needle = trimmed.toLowerCase();
    return commands
      .filter((item) => item.value.trim().startsWith(needle) || item.label.toLowerCase().startsWith(needle))
      .slice(0, 20)
      .map((item) => ({ ...item }));
  }

  const subcommand = trimmed.slice(0, firstSpace).toLowerCase();
  const rest = trimmed.slice(firstSpace + 1);
  const sub = subcommandEntry(entry, subcommand);
  if (sub?.completion === undefined) return [];
  return resolveCompletion(sub.completion, rest, client, { sessionId });
}

async function subagentIdCompletions(spec, prefix, client, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return [];
  try {
    const value = await client.request('subagent.list', { sessionId });
    const needle = String(prefix ?? '').trim().toLowerCase();
    return (value?.supported === true && Array.isArray(value.items) ? value.items : [])
      .filter((item) => item?.kind === 'child' && typeof item.id === 'string' && item.id !== '')
      .filter((item) => needle === '' || `${item.id} ${item.label ?? ''} ${item.title ?? ''}`.toLowerCase().includes(needle))
      .slice(0, 30)
      .map((item) => ({
        value: `${spec.valuePrefix} ${item.id}`,
        label: `${spec.valuePrefix} ${sanitizeText(item.label ?? item.title ?? item.id)}`,
        description: sanitizeText([item.mode, item.activity].filter((part) => typeof part === 'string' && part !== '').join(' · ')),
      }));
  } catch {
    return [];
  }
}

async function skillNameCompletions(spec, prefix, client) {
  try {
    const value = await client.request('skill.list');
    const needle = String(prefix ?? '').trim().toLowerCase();
    return (Array.isArray(value?.skills) ? value.skills : [])
      .filter((skill) => typeof skill?.name === 'string' && skill.name !== '')
      .filter((skill) => needle === '' || `${skill.name} ${skill.description ?? ''}`.toLowerCase().includes(needle))
      .slice(0, 40)
      .map((skill) => ({
        value: `${spec.valuePrefix} ${skill.name}`,
        label: `${spec.valuePrefix} ${skill.name}`,
        description: sanitizeText(oneLine(skill.description ?? '', 100)),
      }));
  } catch {
    return [];
  }
}

function staticCompletions(spec, prefix) {
  const needle = String(prefix ?? '').trim();
  return (Array.isArray(spec.items) ? spec.items : [])
    .filter((item) => needle === '' || String(item.value).endsWith(needle))
    .map((item) => ({ ...item }));
}

/**
 * Detail levels for `/detail` and `Ctrl+G`.
 * @param {string} prefix
 * @returns {Array<{value: string, label: string, description: string}>}
 */
export function detailCompletions(prefix = '') {
  const text = String(prefix ?? '').trim().toLowerCase();
  const descriptions = {
    compact: 'Fold running and completed turn work',
    standard: 'Open the running turn, fold completed turns',
    verbose: 'Expand turn work, tools, and reasoning',
  };
  return DETAIL_LEVELS
    .filter((level) => text === '' || level.startsWith(text))
    .map((level) => ({ value: level, label: level, description: descriptions[level] }));
}

/**
 * Sandbox presets for `/permission`.
 * @param {string} prefix
 * @returns {Array<{value: string, label: string, description: string}>}
 */
export function permissionCompletions(prefix = '') {
  const text = String(prefix ?? '').trim().toLowerCase();
  return PERMISSION_PRESETS
    .filter((item) => text === '' || item.value.toLowerCase().startsWith(text))
    .slice(0, 20)
    .map((item) => ({ value: item.value, label: item.label, description: item.description }));
}

/**
 * User-invocable skills as extra slash commands. Names that collide with a
 * local or Host command are omitted because command adjudication wins.
 * @param {Array<{name?: string, description?: string}>} skills
 * @param {Set<string>} reserved
 * @returns {Array<object>}
 */
export function skillCommandItems(skills, reserved = new Set()) {
  return (Array.isArray(skills) ? skills : [])
    .filter((skill) => typeof skill?.name === 'string' && /^[a-z0-9][a-z0-9-]*$/u.test(skill.name))
    .filter((skill) => !reserved.has(skill.name))
    .slice(0, 200)
    .map((skill) => {
      const description = sanitizeText(oneLine(skill.description ?? 'Skill', 120));
      const source = typeof skill.source === 'string' && skill.source !== '' ? ` · ${skill.source}` : '';
      const hint = typeof skill.argumentHint === 'string' && skill.argumentHint !== '' ? skill.argumentHint : undefined;
      return {
        name: skill.name,
        description: `skill${source}${description === '' ? '' : ` · ${description}`}`,
        ...(hint === undefined ? {} : { argumentHint: hint }),
      };
    });
}

/**
 * Rows for the searchable `/skills` picker.
 * @param {Array<object>} skills
 * @returns {Array<{value: string, label: string, description: string, meta: string, skill: object}>}
 */
export function skillPickerItems(skills) {
  return (Array.isArray(skills) ? skills : []).map((skill) => {
    const hint = typeof skill.argumentHint === 'string' && skill.argumentHint !== '' ? skill.argumentHint : '';
    const source = typeof skill.source === 'string' && skill.source !== ''
      ? (skill.source.startsWith('project-') ? 'project' : skill.source.startsWith('user-') ? 'user' : skill.source)
      : '';
    const meta = [source, skill.modelInvocable === false ? 'user-only' : 'model', hint]
      .filter((part) => part !== '')
      .join(' · ');
    return {
      value: skill.name,
      label: `${skill.name}${hint === '' ? '' : ` ${hint}`}`,
      description: sanitizeText(oneLine(skill.whenToUse ?? skill.description ?? '', 120)),
      meta: sanitizeText(meta),
      skill,
    };
  });
}

/**
 * Merge Host command descriptors after the local catalog, dropping duplicates.
 * @param {Array<object>} local
 * @param {Array<{name: string, description?: string, argumentHint?: string}>} host
 * @returns {Array<object>}
 */
export function mergeHostCommands(local, host) {
  const seen = new Set(local.map((command) => command.name));
  const merged = [...local];
  for (const command of Array.isArray(host) ? host : []) {
    if (typeof command?.name !== 'string' || !/^[a-z0-9_-]+$/u.test(command.name) || seen.has(command.name)) continue;
    seen.add(command.name);
    const argumentHint = typeof command.argumentHint === 'string' && command.argumentHint !== ''
      ? sanitizeText(command.argumentHint)
      : undefined;
    const completions = hostArgumentCompletions({ ...command, argumentHint });
    merged.push({
      name: command.name,
      description: typeof command.description === 'string' ? sanitizeText(command.description) : '',
      ...(argumentHint === undefined ? {} : { argumentHint }),
      ...(completions.length === 0 ? {} : {
        getArgumentCompletions: (prefix) => hostArgumentCompletions({ ...command, argumentHint }, prefix),
      }),
    });
  }
  return merged;
}

/**
 * Session suggestions shared by resume/fork/archive/pin.
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @param {string} prefix
 * @param {{archived?: 'all'|'exclude'|'only'}} [options] - archive filter
 * @returns {Promise<Array<{value: string, label: string, description: string}>>}
 */
export async function sessionTargetCompletions(client, prefix, { archived = 'exclude' } = {}) {
  try {
    const value = await client.request('session.list');
    let archivedIds = new Set();
    if (archived !== 'all') {
      const workspace = await client.request('workspace.list').catch(() => ({ archivedSessionIds: [] }));
      archivedIds = new Set((workspace?.archivedSessionIds ?? []).map(String));
    }
    const needle = String(prefix ?? '').trim().toLowerCase();
    return (value?.items ?? [])
      .filter((item) => item.origin !== 'subagent' && item.blank !== true)
      .filter((item) => {
        if (archived === 'all') return true;
        const isArchived = archivedIds.has(String(item.sessionId));
        return archived === 'only' ? isArchived : !isArchived;
      })
      .filter((item) => matches(`${item.title ?? ''} ${item.cwd ?? ''} ${item.sessionId}`, needle))
      .slice(0, 30)
      .map((item) => ({
        value: item.sessionId,
        label: sanitizeText(typeof item.title === 'string' && item.title !== '' ? item.title : `(untitled) ${item.sessionId.slice(0, 8)}`),
        description: sanitizeText([item.cwd, item.sessionId.slice(0, 8)].filter((part) => typeof part === 'string' && part !== '').join(' · ')),
      }));
  } catch {
    return [];
  }
}

/**
 * Agent-preset suggestions for `/session preset` and `/session new --preset`.
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @param {string} prefix
 * @param {{subcommand?: string}} [options] - text inserted before the preset id
 * @returns {Promise<Array<{value: string, label: string, description: string}>>}
 */
export async function presetCompletions(client, prefix = '', { subcommand = 'preset' } = {}) {
  try {
    const value = await client.request('session.presets');
    if (value?.supported !== true || !Array.isArray(value.presets)) return [];
    const needle = String(prefix ?? '').trim().toLowerCase();
    return value.presets
      .filter((preset) => preset !== null && typeof preset === 'object' && typeof preset.id === 'string' && preset.id !== '')
      .filter((preset) => needle === '' || `${preset.id} ${preset.name ?? ''}`.toLowerCase().includes(needle))
      .slice(0, 50)
      .map((preset) => {
        const markers = [preset.isDefault === true ? 'default' : '', preset.broken ? 'unavailable' : ''].filter(Boolean).join(' · ');
        return {
          value: `${subcommand} ${preset.id}`,
          label: sanitizeText(`${subcommand} ${preset.name ?? preset.id}`),
          description: sanitizeText([preset.description, markers].filter((part) => typeof part === 'string' && part !== '').join(' · ')),
        };
      });
  } catch {
    return [];
  }
}

/**
 * Provider/model suggestions for `/model`.
 * @param {{request(method: string, params?: object): Promise<any>}} client
 * @param {string} prefix
 * @returns {Promise<Array<{value: string, label: string, description: string}>>}
 */
export async function modelCompletions(client, prefix) {
  try {
    const catalog = await client.request('model.catalog');
    const needle = String(prefix ?? '').trim().toLowerCase();
    const items = [];
    if (matches('default', needle)) {
      items.push({
        value: 'default',
        label: 'default',
        description: 'Set the default model for new sessions',
      });
    }
    for (const group of catalog?.groups ?? []) {
      for (const model of group.models ?? []) {
        const label = `${group.id}/${model.id}`;
        if (matches(`${label} ${model.name ?? ''}`, needle)) {
          items.push({
            value: `${group.id} ${model.id}`,
            label: sanitizeText(label),
            description: sanitizeText(typeof model.name === 'string' ? model.name : ''),
          });
        }
      }
    }
    return items.slice(0, 50);
  } catch {
    return [];
  }
}
