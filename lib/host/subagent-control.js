/**
 * Pure helpers for the Host's subagent control routes.
 *
 * DSH 0.3 exposes continuation and interruption through the `ctx.subagents`
 * runtime. These helpers keep capability detection, catalog lookup and row
 * annotation in one place so the server only owns validation and error
 * translation.
 */

/**
 * Which control operations this runtime actually implements.
 *
 * Continuation is a human prompt (`prompt`) and interruption is the user
 * authority on the core primitive (`interrupt`).
 *
 * @param {object|undefined} runtime - `ctx.get('subagents')`
 * @returns {{continue: boolean, interrupt: boolean}}
 */
export function subagentControlCapabilities(runtime) {
  // Continuation reads the durable catalog to verify a child is continuable.
  // Interruption is the 0.3 user authority, addressed by child id only, so it
  // needs no descendant discovery.
  const catalog = typeof runtime?.listDescendants === 'function';
  return {
    continue: catalog && typeof runtime?.prompt === 'function',
    interrupt: typeof runtime?.interruptByUser === 'function' || typeof runtime?.interrupt === 'function',
  };
}

/**
 * Find one child row in a `listDescendants` result by durable id.
 *
 * @param {Array<object>} rows
 * @param {string} childId
 * @returns {object|null}
 */
export function findSubagentRow(rows, childId) {
  const id = String(childId);
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.kind === 'child' && String(row.id) === id) return row;
  }
  return null;
}

/**
 * Attach the action availability the picker renders to one mapped catalog row.
 *
 * DSH 0.3 resumes a continuable child under its live tree root, so a cold
 * direct parent no longer blocks continuation. Interruption only requires a
 * running activity; the Host accepts a no-op for a target that has already
 * settled.
 *
 * @param {object} row - result of `mapSubagentRow`
 * @param {{continue: boolean, interrupt: boolean}} control
 * @param {boolean} parentActive - whether the row's direct parent is live
 * @returns {object}
 */
export function controlSubagentRow(row, control, parentActive) {
  const mode = row?.mode ?? 'unknown';
  const running = row?.activity === 'running';
  return {
    ...row,
    parentActive: parentActive === true,
    canContinue: control?.continue === true && mode === 'continuable',
    canInterrupt: control?.interrupt === true && running,
  };
}
