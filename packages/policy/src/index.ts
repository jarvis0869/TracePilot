import type { ActionContract, Failure } from "@tracepilot/core";

export interface PolicyConfig {
  /** Extra confidence required before recovering a side-effecting action. */
  sideEffectScoreBonus: number;
  /** Max recoveries across a whole workflow run. */
  runRecoveryBudget: number;
}

export const DEFAULT_POLICY: PolicyConfig = { sideEffectScoreBonus: 0.1, runRecoveryBudget: 5 };

export type PolicyDecision =
  | { allow: true; mode: "recover-element" | "re-execute"; reason: string }
  | { allow: false; outcome: "ABSTAINED" | "FAILED"; indeterminate: boolean; reason: string };

/**
 * Conservative retry policy.
 *
 * Invariant: a side-effecting action that may already have reached the
 * application is never re-executed unless its postconditions prove it did
 * not complete — and postconditions cannot prove a negative, so in practice
 * the runtime abstains with an INDETERMINATE result. Exactly-once execution is
 * not claimed; it requires an idempotency key or a server-side lookup that
 * the application must provide.
 */
export function decide(
  action: ActionContract,
  failure: Failure,
  budget: { actionLeft: number; runLeft: number },
): PolicyDecision {
  if (budget.actionLeft <= 0 || budget.runLeft <= 0)
    return { allow: false, outcome: "FAILED", indeterminate: failure.dispatch !== "not-dispatched" && action.risk === "side-effecting", reason: "recovery budget exhausted" };

  const elementProblem = ["SELECTOR_MISSING", "SELECTOR_AMBIGUOUS", "IDENTITY_MISMATCH", "NOT_ACTIONABLE", "DETACHED", "DELAYED_RENDER"].includes(failure.cls);

  if (failure.dispatch === "not-dispatched") {
    if (!action.retry.allowRecovery) return { allow: false, outcome: "FAILED", indeterminate: false, reason: "recovery disabled by contract" };
    if (elementProblem) return { allow: true, mode: "recover-element", reason: "action never dispatched; safe to target another element" };
    if (action.risk !== "side-effecting") return { allow: true, mode: "re-execute", reason: `${action.risk} action not dispatched; safe to retry` };
    return { allow: true, mode: "re-execute", reason: "side-effecting action provably not dispatched" };
  }

  // The action may have reached the application.
  if (action.risk === "side-effecting")
    return {
      allow: false,
      outcome: "ABSTAINED",
      indeterminate: true,
      reason: "side-effecting action may have executed and completion is unverified; retrying could duplicate it",
    };
  if (!action.retry.allowRecovery) return { allow: false, outcome: "FAILED", indeterminate: false, reason: "recovery disabled by contract" };
  return { allow: true, mode: "re-execute", reason: `${action.risk} action; repeating it is safe` };
}
