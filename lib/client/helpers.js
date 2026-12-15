/** Small helpers shared by the non-interactive client adapters. */
import { delimiter } from 'node:path';

/** Best-effort error text for logs and diagnostics. */
export function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** `true`/`false` when the Host advertises capabilities, otherwise unknown. */
export function hostSupports(client, feature) {
  const capabilities = client?.host?.capabilities;
  return Array.isArray(capabilities) ? capabilities.includes(feature) : null;
}

/** Trimmed non-empty value from an environment map, if present. */
export function envText(env, name) {
  const value = env?.[name];
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}

/** Path-delimiter separated allow-dir list from `DSH_ATTACH_ALLOW_DIRS`. */
export function splitAllowDirs(value) {
  if (typeof value !== 'string' || value.trim() === '') return [];
  return value.split(delimiter).map((entry) => entry.trim()).filter((entry) => entry !== '');
}

/** Flatten DSH message content blocks (strings, text, and images). */
export function textOfContent(content) {
  if (typeof content === 'string') return content;
  const parts = [];
  for (const block of Array.isArray(content) ? content : []) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    if (block === null || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push('[image]');
  }
  return parts.join('');
}

/** Human-readable text of one DSH message payload. */
export function textOfMessage(message) {
  if (typeof message === 'string') return message;
  return textOfContent(message?.content);
}

/** Extract the most useful message from a Host error value. */
export function errorTextOf(error) {
  if (typeof error === 'string') return error;
  if (error === null || typeof error !== 'object') return '';
  if (typeof error.message === 'string') return error.message;
  if (typeof error.error === 'string') return error.error;
  return '';
}
