/**
 * Host-side Session status facts for the terminal session board.
 *
 * DSH 0.3 owns Session reading state: the `sessionStatus` service records each
 * Session's completed turn, failure flag, read position and manual-unread mark,
 * and publishes a baseline plus whole-record changes through `follow`.
 *
 * The bridge follows that stream and adds only what the terminal board needs on
 * top of the native record: the completion timestamp (native records carry turn
 * numbers, not times) and the highest-precedence pending interaction. Opening a
 * Session marks it read through the same native service, so the Web client and
 * the terminal agree on what is unread.
 */
const PENDING_RANK = Object.freeze({ approval: 0, 'plan review': 1, question: 1 });

/** Pending kinds the bridge can observe for one Session. */
function isApprovalVisible(approvals) {
  return approvals !== 'web' && approvals !== 'off';
}

function isQuestionVisible(questions) {
  return questions !== 'web' && questions !== 'off';
}

export class SessionStatus {
  #ctx;
  #pendingOf;
  #onChanged;
  #states = new Map();
  #pendingApprovalsVisible;
  #pendingQuestionsVisible;
  #abort = new AbortController();
  #injectHandle = null;
  #task = null;

  /**
   * @param {object} ctx - Host Cordis context
   * @param {{approvals?: string, questions?: string}} config
   * @param {{pendingOf?: (sessionId: string) => object|null, onChanged?: () => void}} [options]
   */
  constructor(ctx, config = {}, { pendingOf, onChanged } = {}) {
    this.#ctx = ctx;
    this.#pendingOf = typeof pendingOf === 'function' ? pendingOf : () => null;
    this.#onChanged = typeof onChanged === 'function' ? onChanged : null;
    this.#pendingApprovalsVisible = isApprovalVisible(config?.approvals ?? 'tui');
    this.#pendingQuestionsVisible = isQuestionVisible(config?.questions ?? 'tui');
    this.#attach();
  }

  /**
   * Subscribe to the Host's `sessionStatus` stream. Uses `ctx.inject` when
   * available so mount order and reloads never drop unread tracking; falls back
   * to a direct lookup on minimal test contexts without `inject`.
   */
  #attach() {
    if (typeof this.#ctx?.inject === 'function') {
      try {
        this.#injectHandle = this.#ctx.inject(['sessionStatus'], (statusCtx) => {
          const service = typeof statusCtx?.get === 'function'
            ? statusCtx.get('sessionStatus')
            : statusCtx?.sessionStatus;
          if (typeof service?.follow !== 'function') return;
          const mountAbort = new AbortController();
          const onParentAbort = () => mountAbort.abort();
          if (this.#abort.signal.aborted) {
            mountAbort.abort();
            return;
          }
          this.#abort.signal.addEventListener('abort', onParentAbort, { once: true });
          const task = this.#follow(service, mountAbort.signal);
          this.#task = task;
          void task.catch(() => {});
          const cleanup = () => {
            this.#abort.signal.removeEventListener('abort', onParentAbort);
            mountAbort.abort();
          };
          if (typeof statusCtx.effect === 'function') {
            statusCtx.effect(() => cleanup, 'dsh-attach: session status follow');
          }
        });
        return;
      } catch {
        // Fall through to direct lookup if the host context rejects inject.
      }
    }
    const service = this.#service();
    if (typeof service?.follow === 'function') {
      this.#task = this.#follow(service, this.#abort.signal);
      void this.#task.catch(() => {});
    }
  }

  /** @returns {object|undefined} the Host reading-state service, when mounted */
  #service() {
    try {
      return typeof this.#ctx?.get === 'function' ? this.#ctx.get('sessionStatus') : undefined;
    } catch {
      return undefined;
    }
  }

  /** Consume the Host baseline and per-record changes until disposal. */
  async #follow(service, signal) {
    try {
      for await (const frame of service.follow(signal)) {
        if (signal.aborted || this.#abort.signal.aborted) return;
        if (frame?.type === 'baseline') {
          this.#states.clear();
          for (const state of Array.isArray(frame.items) ? frame.items : []) this.#apply(state, null);
          this.#notifyChanged();
        } else if (frame?.type === 'changed') {
          this.#apply(frame.state, Date.now());
          this.#notifyChanged();
        }
      }
    } catch {
      // A missing or closing reading service leaves the board without unread
      // facts; list, pending interactions and history still work.
    }
  }

  #notifyChanged() {
    if (this.#onChanged === null) return;
    try {
      this.#onChanged();
    } catch {
      // Observer failures must never break the status stream.
    }
  }

  /**
   * Store one native reading record. `at` is the local observation time of a
   * completion change; a baseline record has none and falls back to the list
   * row's `updatedAt` when rendered.
   *
   * @param {object} state - native `SessionReadState`
   * @param {number|null} at
   */
  #apply(state, at) {
    const sessionId = String(state?.sessionId ?? '');
    if (sessionId === '') return;
    const completedTurn = Number.isSafeInteger(state?.completedTurn) && state.completedTurn >= 0
      ? state.completedTurn
      : 0;
    const readTurn = Number.isSafeInteger(state?.readTurn) && state.readTurn >= 0 ? state.readTurn : 0;
    const previous = this.#states.get(sessionId);
    const completedAt = at === null
      ? previous?.at ?? null
      : previous !== undefined && previous.completedTurn === completedTurn
        ? previous.at
        : at;
    this.#states.set(sessionId, {
      completedTurn,
      failed: state?.failed === true,
      readTurn,
      manualUnread: state?.manualUnread === true,
      at: completedAt,
    });
  }

  /** Whether at least one pending-interaction kind is visible to this bridge. */
  get pendingKnown() {
    return this.#pendingApprovalsVisible || this.#pendingQuestionsVisible;
  }

  /** Whether both approval and question requests are visible to this bridge. */
  get pendingComplete() {
    return this.#pendingApprovalsVisible && this.#pendingQuestionsVisible;
  }

  /**
   * Add the board facts to one `session.list` row.
   *
   * @param {object} summary - `summarizeSession` output
   * @param {object|null} [pending] - highest-precedence pending interaction
   * @returns {object}
   */
  decorate(summary, pending = this.#pendingOf(String(summary?.sessionId ?? ''))) {
    const sessionId = String(summary?.sessionId ?? '');
    const state = this.#states.get(sessionId);
    const lastTurn = state !== undefined && state.completedTurn > 0
      ? {
        turn: state.completedTurn,
        at: state.at ?? (Number(summary?.updatedAt) || 0),
        failed: state.failed,
      }
      : null;
    return {
      ...summary,
      pending: pending ?? null,
      pendingKnown: this.pendingKnown,
      pendingComplete: this.pendingComplete,
      lastTurn,
      unread: state !== undefined && (state.manualUnread || state.completedTurn > state.readTurn),
    };
  }

  /**
   * Mark one Session read through the Host service that owns reading state.
   *
   * The local record advances first so the board does not flicker back to
   * unread while the service publishes its change.
   *
   * @param {string} sessionId
   */
  markRead(sessionId) {
    const id = String(sessionId ?? '');
    if (id === '') return;
    const state = this.#states.get(id);
    if (state === undefined) return;
    const throughTurn = state.completedTurn;
    state.readTurn = Math.max(state.readTurn, throughTurn);
    state.manualUnread = false;
    const service = this.#service();
    if (typeof service?.mark !== 'function') return;
    try {
      Promise.resolve(service.mark(id, { type: 'read', throughTurn })).catch(() => {
        // Reading-state sync is best effort; the local record still advances.
      });
    } catch {
      // An optional Host service must never break opening a Session.
    }
  }

  dispose() {
    try {
      this.#abort.abort();
    } catch {
      // An already-disposed context is fine.
    }
    try {
      if (typeof this.#injectHandle === 'function') this.#injectHandle();
      else if (typeof this.#injectHandle?.dispose === 'function') this.#injectHandle.dispose();
    } catch {
      // An already-disposed child fork is fine.
    }
    this.#injectHandle = null;
    this.#states.clear();
    this.#task = null;
  }
}

/**
 * Pick the highest-precedence pending interaction for the board.
 * Approvals outrank questions; within one kind the oldest wait wins.
 *
 * @param {Iterable<object>} entries - bridge pending entries
 * @param {string} sessionId
 * @returns {{kind: string, toolName: string|null, at: number, count: number}|null}
 */
export function summarizePending(entries, sessionId) {
  let best = null;
  let count = 0;
  for (const entry of entries) {
    if (entry?.settled === true || String(entry?.sessionId ?? '') !== String(sessionId)) continue;
    const planReview = entry.kind === 'question'
      && Array.isArray(entry.request?.questions)
      && entry.request.questions.some((question) => question?.intent?.kind === 'plan-review');
    const kind = planReview ? 'plan review' : entry.kind === 'question' ? 'question' : 'approval';
    const candidate = {
      kind,
      toolName: typeof entry.request?.toolName === 'string' ? entry.request.toolName : null,
      at: Number(entry.at) || 0,
    };
    count += 1;
    if (
      best === null ||
      PENDING_RANK[candidate.kind] < PENDING_RANK[best.kind] ||
      (PENDING_RANK[candidate.kind] === PENDING_RANK[best.kind] && candidate.at < best.at)
    ) {
      best = candidate;
    }
  }
  return best === null ? null : { ...best, count };
}
