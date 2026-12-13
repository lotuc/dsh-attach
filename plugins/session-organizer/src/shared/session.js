/**
 * Shared predicates for DSH session and workspace rows.
 *
 * The panel's subagent counter and its list filter must agree on what a
 * subagent row is. The parent-link walk lives in `src/client/derive.js`;
 * workspace identity is read directly by grouping.
 */

/**
 * Whether a Session list row is a subagent. DSH marks these with
 * `origin === 'subagent'`; a parent link alone is not enough, because a fork
 * keeps its parent id while remaining a normal Session.
 * @param {object | null | undefined} session
 * @returns {boolean}
 */
export function isSubagentSession(session) {
  return session !== null && typeof session === 'object' && session.origin === 'subagent';
}
