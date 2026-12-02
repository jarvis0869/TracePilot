/**
 * Explicit action lifecycle. A small, exhaustively-checked transition table
 * rather than XState: the graph is fixed, has no parallel or hierarchical
 * states, and must be trivially serializable into traces. See docs/adr/0002.
 */
export const STATES = [
  "PENDING",
  "RESOLVING",
  "VALIDATING",
  "EXECUTING",
  "VERIFYING",
  "CLASSIFYING_FAILURE",
  "DISCOVERING_CANDIDATES",
  "RANKING_CANDIDATES",
  "POLICY_CHECK",
  "RECOVERING",
  "VERIFYING_RECOVERY",
  "SUCCEEDED",
  "ABSTAINED",
  "FAILED",
] as const;
export type State = (typeof STATES)[number];

export const TERMINAL: ReadonlySet<State> = new Set(["SUCCEEDED", "ABSTAINED", "FAILED"]);

export const TRANSITIONS: Readonly<Record<State, readonly State[]>> = {
  PENDING: ["RESOLVING", "FAILED"],
  RESOLVING: ["VALIDATING", "CLASSIFYING_FAILURE"],
  VALIDATING: ["EXECUTING", "CLASSIFYING_FAILURE"],
  EXECUTING: ["VERIFYING", "CLASSIFYING_FAILURE"],
  VERIFYING: ["SUCCEEDED", "CLASSIFYING_FAILURE"],
  // RESOLVING: re-resolve after the DOM settles (delayed render / detached element).
  CLASSIFYING_FAILURE: ["RESOLVING", "DISCOVERING_CANDIDATES", "POLICY_CHECK", "ABSTAINED", "FAILED"],
  DISCOVERING_CANDIDATES: ["RANKING_CANDIDATES", "FAILED"],
  // RESOLVING: re-observe once after the DOM changes when evidence was insufficient (experimental A2).
  RANKING_CANDIDATES: ["POLICY_CHECK", "ABSTAINED", "RESOLVING"],
  POLICY_CHECK: ["RECOVERING", "ABSTAINED", "FAILED"],
  RECOVERING: ["VERIFYING_RECOVERY", "CLASSIFYING_FAILURE", "ABSTAINED", "FAILED"],
  // CLASSIFYING_FAILURE only while the recovery budget allows another attempt.
  VERIFYING_RECOVERY: ["SUCCEEDED", "CLASSIFYING_FAILURE", "ABSTAINED", "FAILED"],
  SUCCEEDED: [],
  ABSTAINED: [],
  FAILED: [],
};

export interface Transition {
  seq: number;
  from: State;
  to: State;
  /** ms since the action started (monotonic clock). */
  atMs: number;
  /** wall clock, ISO-8601 */
  at: string;
  reason?: string;
  /** seq of the transition that caused this one (causal link). */
  causedBy?: number;
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: State,
    readonly to: State,
  ) {
    super(`Illegal transition ${from} -> ${to}`);
  }
}

export class ActionMachine {
  private _state: State = "PENDING";
  readonly transitions: Transition[] = [];
  private readonly t0 = performance.now();
  /** Count of entries into CLASSIFYING_FAILURE; bounded by the engine's budget. */
  failures = 0;

  constructor(
    readonly actionId: string,
    /** Absolute cap on transitions; a hard backstop against loops even if budgets are misconfigured. */
    private readonly maxTransitions = 64,
  ) {}

  get state(): State {
    return this._state;
  }

  get terminal(): boolean {
    return TERMINAL.has(this._state);
  }

  elapsedMs(): number {
    return performance.now() - this.t0;
  }

  to(next: State, reason?: string): Transition {
    if (!TRANSITIONS[this._state].includes(next)) throw new IllegalTransitionError(this._state, next);
    if (this.transitions.length >= this.maxTransitions && !TERMINAL.has(next))
      throw new Error(`Transition cap (${this.maxTransitions}) exceeded for action ${this.actionId}`);
    if (next === "CLASSIFYING_FAILURE") this.failures++;
    const prev = this.transitions.at(-1);
    const t: Transition = {
      seq: this.transitions.length,
      from: this._state,
      to: next,
      atMs: Math.round(this.elapsedMs() * 10) / 10,
      at: new Date().toISOString(),
      ...(reason ? { reason } : {}),
      ...(prev ? { causedBy: prev.seq } : {}),
    };
    this.transitions.push(t);
    this._state = next;
    return t;
  }
}
