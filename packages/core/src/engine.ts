import type { Locator, Page } from "playwright";
import {
  DEFAULT_RANKING,
  DEFAULT_SNAPSHOT,
  candidateLocator,
  fingerprintLocator,
  rankCandidates,
  scoreCandidate,
  snapshotCandidates,
  summarize,
  toTarget,
  type ElementFingerprint,
  type RankingPolicy,
  type RankingResult,
  type SnapshotOptions,
  type TargetFingerprint,
} from "@tracepilot/recovery";
import { checkConditions, redactUrl, type ConditionResult } from "./conditions.js";
import { classifyActionError, firstLine, waitForDomChange, waitForDomQuiet, type Failure } from "./classify.js";
import type { ActionContract } from "./contract.js";
import { ActionMachine, type State, type Transition } from "./machine.js";
import { DEFAULT_POLICY, decide, type PolicyConfig, type PolicyDecision } from "@tracepilot/policy";

// ----------------------------------------------------------------- types ---

export type Outcome = "SUCCEEDED" | "ABSTAINED" | "FAILED" | "SKIPPED";

export interface RecoveryRecord {
  attempt: number;
  failure: Failure;
  strategy: "recover-element" | "re-execute" | "none";
  policy: PolicyDecision;
  ranking?: {
    considered: number;
    visitedNodes: number;
    truncated: boolean;
    skippedFrames: number;
    skippedShadowRoots: number;
    decision: RankingResult["decision"]["kind"];
    abstainReason?: string;
    margin?: number;
    minScore: number;
    minMargin: number;
    top: {
      rank: number;
      cid: number;
      summary: string;
      score: number;
      contributions: RankingResult["ranked"][number]["contributions"];
    }[];
    rejected: RankingResult["rejected"];
  };
  chosen?: { cid: number; summary: string; score: number };
  timings: { discoverMs?: number; rankMs?: number; executeMs?: number; verifyMs?: number };
  result: "recovered" | "abstained" | "failed" | "pending";
}

export interface ActionResult {
  actionId: string;
  type: ActionContract["type"];
  description: string;
  risk: ActionContract["risk"];
  outcome: Outcome;
  /** The input event / navigation was performed at the browser level. */
  executed: boolean;
  /** The intended application-level effect was observed via postconditions. */
  verified: boolean;
  /** Completion could not be determined and a side effect may have happened. */
  indeterminate: boolean;
  recovered: boolean;
  reason?: string;
  failures: Failure[];
  transitions: Transition[];
  preconditions: ConditionResult[];
  postconditions: ConditionResult[];
  recovery: RecoveryRecord[];
  resolvedBy?: "preferred-locator" | "target-locator" | "recovery";
  identityScore?: number;
  fingerprint?: ElementFingerprint;
  output?: string;
  timings: {
    totalMs: number;
    resolveMs: number;
    executeMs: number;
    verifyMs: number;
    recoveryMs: number;
  };
  startedAt: string;
}

export interface EngineOptions {
  ranking?: RankingPolicy;
  policy?: PolicyConfig;
  snapshot?: SnapshotOptions;
  /** Below this identity score the preferred locator is treated as pointing at the wrong element. */
  identityThreshold?: number;
  /**
   * How long the preferred locator may take to attach before we classify.
   * Late renders beyond this are still caught by one MutationObserver-based
   * settle wait. Default 1000 ms.
   */
  resolveTimeoutMs?: number;
  /**
   * Max time to wait for postconditions after an action. Kept below the
   * action budget so a safe retry still has time. Default 3000 ms.
   */
  verifyTimeoutMs?: number;
  /** EXPERIMENTAL (C2). Run budget = max(configured, number of element actions). Per-action caps unchanged. */
  scaleRunBudget?: boolean;
  /** EXPERIMENTAL (C3). Skip the second DOM-quiet wait before discovery when a settle wait just ran. */
  singleSettle?: boolean;
  /**
   * EXPERIMENTAL (A1). Stop waiting for a missing preferred locator once the DOM
   * has been quiet for 250 ms, instead of always waiting up to resolveTimeoutMs.
   */
  adaptiveResolve?: boolean;
  /**
   * EXPERIMENTAL (A2). When ranking abstains because no candidate is good enough
   * (low confidence or no candidates; never ambiguity or missing identity evidence),
   * wait once for the DOM to change, then re-resolve and, if needed, re-rank.
   * Thresholds, margin, identity rule and policy are unchanged.
   */
  reobserve?: boolean;
  /**
   * EXPERIMENTAL (A1F). With adaptiveResolve: when ranking finds no good-enough
   * candidate (low confidence or none), fall back to the original path: keep
   * waiting for the preferred locator for the part of the original waits
   * (resolveTimeoutMs, then the 1500 ms settle window) that A1 did not use,
   * then re-resolve. Never waits longer than the original path would have.
   */
  adaptiveFallback?: boolean;
  /** Ablation: skip declared postconditions (implicit fill/select checks still run). */
  verifyPostconditions?: boolean;
  /** Disable all recovery (baseline mode). */
  recoveryEnabled?: boolean;
  store?: FingerprintStore;
  onTransition?: (actionId: string, t: Transition) => void;
}

/** Learned element identities, keyed by action id. Updated only on verified success via a non-recovered path. */
export interface FingerprintStore {
  get(actionId: string): TargetFingerprint | undefined;
  set(actionId: string, fp: TargetFingerprint): void;
}

export class MemoryFingerprintStore implements FingerprintStore {
  private m = new Map<string, TargetFingerprint>();
  get(id: string) {
    return this.m.get(id);
  }
  set(id: string, fp: TargetFingerprint) {
    this.m.set(id, fp);
  }
  entries() {
    return [...this.m.entries()];
  }
}

export interface RunState {
  recoveriesUsed: number;
}

// ---------------------------------------------------------------- engine ---

const TOP_N = 8;

export function effectiveTarget(action: ActionContract, store?: FingerprintStore): TargetFingerprint | undefined {
  const learned = store?.get(action.id);
  const declared = action.target;
  if (!learned && !declared) return undefined;
  return { ...(learned ?? {}), ...(declared ?? {}) };
}

/** Locator derived from the semantic target when no explicit locator is given. */
function targetLocator(page: Page, t: NonNullable<ActionContract["target"]>): Locator | undefined {
  let scope: Page | Locator = page;
  if (t.container && t.containerRole)
    scope = page.getByRole(t.containerRole as Parameters<Page["getByRole"]>[0], { name: t.container, exact: true });
  if (t.testId) return scope.getByTestId(t.testId);
  if (t.role && t.name) return scope.getByRole(t.role as Parameters<Page["getByRole"]>[0], { name: t.name, exact: true });
  if (t.label) return scope.getByLabel(t.label, { exact: true });
  return undefined;
}

async function perform(page: Page, action: ActionContract, loc: Locator | undefined, timeoutMs: number): Promise<string | undefined> {
  const timeout = Math.max(100, timeoutMs);
  switch (action.type) {
    case "navigate":
      await page.goto(action.url!, { waitUntil: "domcontentloaded", timeout });
      return;
    case "click":
      await loc!.click({ timeout });
      return;
    case "fill":
      await loc!.fill(action.value!, { timeout });
      return;
    case "select":
      await loc!.selectOption(action.value!, { timeout });
      return;
    case "read":
      return ((await loc!.textContent({ timeout })) ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
    case "assert":
      return;
  }
}

/** Effect checks implied by the action type, independent of declared postconditions. */
async function implicitCheck(action: ActionContract, loc: Locator | undefined, timeoutMs: number): Promise<ConditionResult[]> {
  if (!loc || (action.type !== "fill" && action.type !== "select")) return [];
  const t0 = performance.now();
  const deadline = t0 + timeoutMs;
  let ok = false;
  let observed = "";
  do {
    try {
      const v = await loc.inputValue({ timeout: 300 });
      if (action.type === "fill") ok = v === action.value;
      else {
        const label = await loc.evaluate((el) => (el as HTMLSelectElement).selectedOptions?.[0]?.label ?? "");
        ok = v === action.value || label === action.value;
      }
      observed = ok ? "value applied" : "value differs";
    } catch (e) {
      observed = `error: ${firstLine(e)}`;
    }
    if (!ok) await new Promise((r) => setTimeout(r, 50));
  } while (!ok && performance.now() < deadline);
  return [
    {
      condition: { kind: "value", selector: "(acted element)", equals: "(action value)", description: `implicit: ${action.type} applied` },
      ok,
      observed,
      ms: Math.round(performance.now() - t0),
    },
  ];
}

export async function executeAction(
  page: Page,
  action: ActionContract,
  opts: EngineOptions = {},
  run: RunState = { recoveriesUsed: 0 },
): Promise<ActionResult> {
  const ranking = opts.ranking ?? DEFAULT_RANKING;
  const policyCfg = opts.policy ?? DEFAULT_POLICY;
  const recoveryEnabled = opts.recoveryEnabled ?? true;
  const declaredPost = opts.verifyPostconditions === false ? [] : action.postconditions;
  const identityThreshold = opts.identityThreshold ?? 0.45;
  const resolveTimeoutMs = opts.resolveTimeoutMs ?? 1000;
  const verifyTimeoutMs = opts.verifyTimeoutMs ?? 3000;
  const m = new ActionMachine(action.id);
  const startedAt = new Date().toISOString();
  const deadline = performance.now() + action.timeoutMs;
  const remaining = () => Math.max(0, deadline - performance.now());
  const target = effectiveTarget(action, opts.store);

  const r: ActionResult = {
    actionId: action.id,
    type: action.type,
    description: action.description,
    risk: action.risk,
    outcome: "FAILED",
    executed: false,
    verified: false,
    indeterminate: false,
    recovered: false,
    failures: [],
    transitions: m.transitions,
    preconditions: [],
    postconditions: [],
    recovery: [],
    timings: { totalMs: 0, resolveMs: 0, executeMs: 0, verifyMs: 0, recoveryMs: 0 },
    startedAt,
  };
  const go = (s: State, reason?: string) => {
    const t = m.to(s, reason);
    opts.onTransition?.(action.id, t);
  };
  const finish = (outcome: Exclude<Outcome, "SKIPPED">, reason?: string): ActionResult => {
    go(outcome, reason);
    r.outcome = outcome;
    if (reason) r.reason = reason;
    r.timings.totalMs = Math.round(m.elapsedMs());
    return r;
  };

  let loc: Locator | undefined;
  let failure: Failure | undefined;
  let settleUsed = false;
  let justSettled = false;
  let reobserved = false;
  let resolveWaitedMs = 0;
  let settleWaitedMs = 0;
  const SETTLE_MAX_MS = 1500;
  let recoveriesHere = 0;
  const needsElement = ["click", "fill", "select", "read"].includes(action.type);

  // ---- RESOLVING ----------------------------------------------------------
  const resolve = async (): Promise<Failure | undefined> => {
    const t0 = performance.now();
    try {
      if (!needsElement) return undefined;
      const candidate = action.locator ? page.locator(action.locator) : action.target ? targetLocator(page, action.target) : undefined;
      if (!candidate) return { cls: "SELECTOR_MISSING", message: "no usable locator could be derived from the target", dispatch: "not-dispatched" };
      const budget = Math.min(resolveTimeoutMs, Math.max(250, remaining() / 4));
      const appeared = candidate.first().waitFor({ state: "attached", timeout: budget }).then(
        () => true,
        () => false,
      );
      const tw = performance.now();
      if (opts.adaptiveResolve) await Promise.race([appeared, waitForDomQuiet(page, 250, budget).then(() => false)]);
      else await appeared;
      resolveWaitedMs = Math.max(resolveWaitedMs, performance.now() - tw);
      const n = await candidate.count();
      if (n === 0) return { cls: "SELECTOR_MISSING", message: `preferred locator matched 0 elements within ${Math.round(budget)} ms`, dispatch: "not-dispatched", matchCount: 0 };
      if (n > 1) return { cls: "SELECTOR_AMBIGUOUS", message: `preferred locator matched ${n} elements`, dispatch: "not-dispatched", matchCount: n };
      loc = candidate;
      r.resolvedBy = action.locator ? "preferred-locator" : "target-locator";
      return undefined;
    } finally {
      r.timings.resolveMs += performance.now() - t0;
    }
  };

  go("RESOLVING");
  failure = await resolve();

  // Main loop: each iteration starts either at VALIDATING (resolved) or at CLASSIFYING_FAILURE.
  for (;;) {
    if (!failure) {
      // ---- VALIDATING -------------------------------------------------------
      go("VALIDATING");
      if (loc && target && recoveryEnabled && r.resolvedBy !== "recovery") {
        const fp = await fingerprintLocator(page, loc).catch(() => null);
        // No comparable features means no evidence either way: skip the check rather than call it a mismatch.
        const scored = fp ? scoreCandidate(target, fp, ranking) : null;
        if (fp && scored && scored.contributions.length > 0) {
          r.fingerprint = fp;
          r.identityScore = round(scored.score);
          if (r.identityScore < identityThreshold)
            failure = {
              cls: "IDENTITY_MISMATCH",
              message: `preferred locator resolves to ${summarize(fp)} (identity score ${r.identityScore} < ${identityThreshold})`,
              dispatch: "not-dispatched",
            };
        }
      }
      if (!failure && action.preconditions.length) {
        const pre = await checkConditions(page, action.preconditions, Math.min(2000, remaining()));
        r.preconditions = pre.results;
        if (!pre.ok)
          failure = {
            cls: "PRECONDITION_FAILED",
            message: pre.results.filter((x) => !x.ok).map((x) => `${x.condition.kind}: ${x.observed}`).join("; "),
            dispatch: "not-dispatched",
          };
      }
      if (!failure) {
        // ---- EXECUTING ------------------------------------------------------
        go("EXECUTING");
        const t0 = performance.now();
        try {
          const out = await perform(page, action, loc, Math.min(5000, remaining()));
          if (out !== undefined) r.output = out;
          r.executed = true;
        } catch (e) {
          failure = classifyActionError(e);
          if (failure.dispatch !== "not-dispatched") r.executed = true;
        }
        r.timings.executeMs += performance.now() - t0;
      }
      if (!failure) {
        // ---- VERIFYING ------------------------------------------------------
        go("VERIFYING");
        const t0 = performance.now();
        const vt = Math.min(verifyTimeoutMs, Math.max(200, remaining()));
        const [imp, post] = await Promise.all([implicitCheck(action, loc, vt), checkConditions(page, declaredPost, vt, action.evidence)]);
        r.postconditions = [...imp, ...post.results];
        r.timings.verifyMs += performance.now() - t0;
        if (imp.every((x) => x.ok) && post.ok) {
          r.verified = true;
          if (r.resolvedBy !== "recovery" && loc && opts.store) {
            const fp = r.fingerprint ?? (await fingerprintLocator(page, loc).catch(() => null));
            if (fp) opts.store.set(action.id, toTarget(fp));
          }
          return finish("SUCCEEDED");
        }
        failure = {
          cls: "UNVERIFIED_COMPLETION",
          message: r.postconditions.filter((x) => !x.ok).map((x) => `${x.condition.description ?? x.condition.kind}: ${x.observed}`).join("; "),
          dispatch: "dispatched",
        };
      }
    }

    // ---- CLASSIFYING_FAILURE ------------------------------------------------
    r.failures.push(failure);
    go("CLASSIFYING_FAILURE", `${failure.cls}: ${failure.message}`);

    if (failure.cls === "PRECONDITION_FAILED") return finish("FAILED", "precondition not satisfied; application is in an unexpected state");
    if (!recoveryEnabled) {
      r.indeterminate = action.risk === "side-effecting" && failure.dispatch !== "not-dispatched";
      return finish("FAILED", "recovery disabled");
    }

    // The policy decides before the time check, so an unverified side effect
    // is always reported as ABSTAINED/indeterminate, never as a timeout.
    const pd = decide(action, failure, {
      actionLeft: action.retry.maxRecoveries - recoveriesHere,
      runLeft: policyCfg.runRecoveryBudget - run.recoveriesUsed,
    });
    const rec: RecoveryRecord = { attempt: recoveriesHere + 1, failure, strategy: pd.allow ? pd.mode : "none", policy: pd, timings: {}, result: "pending" };
    if (!pd.allow) {
      r.recovery.push({ ...rec, result: pd.outcome === "ABSTAINED" ? "abstained" : "failed" });
      r.indeterminate = pd.indeterminate;
      return finish(pd.outcome, pd.reason);
    }
    if (remaining() <= 50) return finish("FAILED", "time budget exhausted");

    // Delayed render: give the DOM one event-driven chance to settle, then re-resolve.
    if (failure.cls === "SELECTOR_MISSING" && action.locator && !settleUsed) {
      settleUsed = true;
      const q = await waitForDomQuiet(page, 250, Math.min(SETTLE_MAX_MS, remaining()));
      settleWaitedMs = q.ms;
      justSettled = true;
      const n = await page.locator(action.locator).count().catch(() => 0);
      if (n === 1) {
        failure = { cls: "DELAYED_RENDER", message: `element appeared after DOM settled (${q.ms} ms)`, dispatch: "not-dispatched" };
        r.failures.push(failure);
        go("RESOLVING", "DELAYED_RENDER: re-resolving after DOM settled");
        failure = await resolve();
        continue;
      }
    }
    if (failure.cls === "DETACHED" && !settleUsed) {
      settleUsed = true;
      go("RESOLVING", "DETACHED: re-resolving");
      failure = await resolve();
      continue;
    }


    r.recovery.push(rec);
    const tRec = performance.now();
    let recLoc: Locator | undefined = loc;
    if (pd.mode === "recover-element") {
      if (!target) {
        rec.result = "failed";
        return finish("FAILED", "no semantic target description or learned fingerprint; cannot recover element");
      }
      // ---- DISCOVERING_CANDIDATES -----------------------------------------
      go("DISCOVERING_CANDIDATES");
      const t0 = performance.now();
      if (!(opts.singleSettle && justSettled)) await waitForDomQuiet(page, 150, Math.min(1000, remaining()));
      justSettled = false;
      const snap = await snapshotCandidates(page, opts.snapshot ?? DEFAULT_SNAPSHOT).catch((e) => {
        rec.result = "failed";
        return e as Error;
      });
      rec.timings.discoverMs = Math.round(performance.now() - t0);
      if (snap instanceof Error) return finish("FAILED", `candidate discovery failed: ${firstLine(snap)}`);
      // ---- RANKING_CANDIDATES ---------------------------------------------
      go("RANKING_CANDIDATES", `${snap.candidates.length} candidates`);
      const t1 = performance.now();
      const minScore = ranking.minScore + (action.risk === "side-effecting" ? policyCfg.sideEffectScoreBonus : 0);
      const rk = rankCandidates(target, snap.candidates, action.type, ranking, minScore);
      rec.timings.rankMs = Math.round(performance.now() - t1);
      rec.ranking = {
        considered: rk.considered,
        visitedNodes: snap.visitedNodes,
        truncated: snap.truncated,
        skippedFrames: snap.skippedFrames,
        skippedShadowRoots: snap.skippedShadowRoots,
        decision: rk.decision.kind,
        ...(rk.decision.kind === "abstain" ? { abstainReason: rk.decision.reason } : {}),
        ...(rk.decision.margin !== undefined ? { margin: round(rk.decision.margin) } : {}),
        minScore,
        minMargin: ranking.minMargin,
        top: rk.ranked.slice(0, TOP_N).map((c, i) => ({
          rank: i + 1,
          cid: c.cid,
          summary: summarize(c.fingerprint),
          score: round(c.score),
          contributions: c.contributions.map((x) => ({ ...x, similarity: round(x.similarity), weight: round(x.weight), contribution: round(x.contribution) })),
        })),
        rejected: rk.rejected.slice(0, 20),
      };
      if (rk.decision.kind === "abstain") {
        rec.result = "abstained";
        // A1F: A1 gave up early and the evidence is insufficient: spend the rest of the original resolve budget.
        if (opts.adaptiveResolve && opts.adaptiveFallback && !reobserved && action.locator && (rk.decision.reason === "low-confidence" || rk.decision.reason === "no-candidates")) {
          reobserved = true;
          // The original path would have waited up to resolveTimeoutMs, then up to SETTLE_MAX_MS: return only what A1 did not use.
          const left = Math.min(resolveTimeoutMs - resolveWaitedMs + (SETTLE_MAX_MS - settleWaitedMs), remaining() - 300);
          if (left > 0) {
            const ok = await page.locator(action.locator).first().waitFor({ state: "attached", timeout: left }).then(() => true, () => false);
            if (ok) {
              r.timings.recoveryMs += performance.now() - tRec;
              go("RESOLVING", `fallback: ${rk.decision.reason}; preferred locator appeared within the original resolve budget`);
              failure = await resolve();
              continue;
            }
          }
        }
        // A2: not enough evidence yet. The page may still be rendering: observe once more.
        if (opts.reobserve && !reobserved && (rk.decision.reason === "low-confidence" || rk.decision.reason === "no-candidates") && remaining() > 400) {
          reobserved = true;
          const ch = await waitForDomChange(page, Math.min(1500, remaining() - 300));
          // The element may have appeared between the snapshot and the start of the wait.
          const appearedMeanwhile = action.locator ? (await page.locator(action.locator).count().catch(() => 0)) > 0 : false;
          if (ch.changed || appearedMeanwhile) {
            r.timings.recoveryMs += performance.now() - tRec;
            go("RESOLVING", `re-observe: ${rk.decision.reason}; ${ch.changed ? `DOM changed within ${ch.ms} ms` : "preferred locator now matches"}`);
            failure = await resolve();
            continue;
          }
        }
        r.timings.recoveryMs += performance.now() - tRec;
        const why =
          rk.decision.reason === "ambiguous"
            ? `ambiguous: top two candidates within margin ${round(rk.decision.margin ?? 0)} < ${ranking.minMargin}`
            : rk.decision.reason === "low-confidence"
              ? `low confidence: best score ${round(rk.decision.best?.score ?? 0)} < ${minScore}`
              : rk.decision.reason === "no-identity-evidence"
                ? `best candidate ${summarize(rk.decision.best!.fingerprint)} matches only by role/context, with no name, label or stable-attribute evidence`
                : "no admissible candidates";
        return finish("ABSTAINED", why);
      }
      const best = rk.decision.best;
      rec.chosen = { cid: best.cid, summary: summarize(best.fingerprint), score: round(best.score) };
      recLoc = candidateLocator(page, best.cid);
      r.fingerprint = best.fingerprint;
      go("POLICY_CHECK", `${pd.reason}; score ${round(best.score)} ≥ ${minScore}, margin ${round(rk.decision.margin)}`);
    } else {
      go("POLICY_CHECK", pd.reason);
    }

    // ---- RECOVERING -----------------------------------------------------------
    recoveriesHere++;
    run.recoveriesUsed++;
    go("RECOVERING", `attempt ${recoveriesHere}/${action.retry.maxRecoveries} (${pd.mode})`);
    const t2 = performance.now();
    try {
      const out = await perform(page, action, recLoc, Math.min(5000, remaining()));
      if (out !== undefined) r.output = out;
      r.executed = true;
      rec.timings.executeMs = Math.round(performance.now() - t2);
    } catch (e) {
      rec.timings.executeMs = Math.round(performance.now() - t2);
      const f = classifyActionError(e);
      rec.result = "failed";
      r.timings.recoveryMs += performance.now() - tRec;
      if (f.dispatch !== "not-dispatched") r.executed = true;
      // Back to the top of the loop: RECOVERING -> CLASSIFYING_FAILURE. The
      // policy check there enforces the per-action and per-run budgets, so
      // recovery can never recurse unboundedly.
      failure = f;
      continue;
    }

    // ---- VERIFYING_RECOVERY -----------------------------------------------
    go("VERIFYING_RECOVERY");
    const t3 = performance.now();
    const vt = Math.min(verifyTimeoutMs, Math.max(200, remaining()));
    const [imp, post] = await Promise.all([implicitCheck(action, recLoc, vt), checkConditions(page, declaredPost, vt, action.evidence)]);
    r.postconditions = [...imp, ...post.results];
    rec.timings.verifyMs = Math.round(performance.now() - t3);
    r.timings.verifyMs += performance.now() - t3;
    r.timings.recoveryMs += performance.now() - tRec;
    if (imp.every((x) => x.ok) && post.ok) {
      rec.result = "recovered";
      r.verified = true;
      r.recovered = true;
      r.resolvedBy = pd.mode === "recover-element" ? "recovery" : r.resolvedBy;
      return finish("SUCCEEDED", pd.mode === "recover-element" ? `recovered via ${rec.chosen?.summary}` : "succeeded on safe retry");
    }
    rec.result = "failed";
    failure = {
      cls: "UNVERIFIED_COMPLETION",
      message: r.postconditions.filter((x) => !x.ok).map((x) => `${x.condition.description ?? x.condition.kind}: ${x.observed}`).join("; "),
      dispatch: "dispatched",
    };
    if (action.risk === "side-effecting") {
      r.failures.push(failure);
      r.indeterminate = true;
      return finish("ABSTAINED", "recovered action executed but completion is unverified; not retrying a side-effecting action");
    }
    // Loop back: VERIFYING_RECOVERY -> CLASSIFYING_FAILURE (legal edge).
  }
}

// --------------------------------------------------------------- workflow ---

export interface RunResult {
  runId: string;
  outcome: "SUCCEEDED" | "ABSTAINED" | "FAILED";
  actions: ActionResult[];
  recoveriesUsed: number;
  totalMs: number;
  startedAt: string;
  finalUrl: string;
}

/**
 * Execute actions in declared order. An action whose dependency did not
 * succeed is SKIPPED. The run outcome is the worst action outcome, with
 * ABSTAINED ranking between SUCCEEDED and FAILED.
 */
export async function runWorkflow(page: Page, runId: string, actions: ActionContract[], opts: EngineOptions = {}): Promise<RunResult> {
  const t0 = performance.now();
  const startedAt = new Date().toISOString();
  const run: RunState = { recoveriesUsed: 0 };
  if (opts.scaleRunBudget) {
    const base = opts.policy ?? DEFAULT_POLICY;
    const elementActions = actions.filter((a) => a.type !== "navigate" && a.type !== "assert").length;
    opts = { ...opts, policy: { ...base, runRecoveryBudget: Math.max(base.runRecoveryBudget, elementActions) } };
  }
  const results: ActionResult[] = [];
  const byId = new Map<string, ActionResult>();
  let stop = false;
  for (const a of actions) {
    const blocked = stop || a.dependsOn.some((d) => byId.get(d)?.outcome !== "SUCCEEDED");
    if (blocked) {
      const skipped: ActionResult = {
        actionId: a.id,
        type: a.type,
        description: a.description,
        risk: a.risk,
        outcome: "SKIPPED",
        executed: false,
        verified: false,
        indeterminate: false,
        recovered: false,
        reason: "an earlier action did not succeed",
        failures: [],
        transitions: [],
        preconditions: [],
        postconditions: [],
        recovery: [],
        timings: { totalMs: 0, resolveMs: 0, executeMs: 0, verifyMs: 0, recoveryMs: 0 },
        startedAt: new Date().toISOString(),
      };
      results.push(skipped);
      byId.set(a.id, skipped);
      continue;
    }
    const res = await executeAction(page, a, opts, run);
    for (const k of ["resolveMs", "executeMs", "verifyMs", "recoveryMs"] as const) res.timings[k] = Math.round(res.timings[k]);
    results.push(res);
    byId.set(a.id, res);
    // Workflows are sequential by default: stop after the first non-success.
    if (res.outcome !== "SUCCEEDED") stop = true;
  }
  const outcomes = results.map((x) => x.outcome);
  const outcome = outcomes.includes("FAILED") ? "FAILED" : outcomes.includes("ABSTAINED") ? "ABSTAINED" : outcomes.every((o) => o === "SUCCEEDED") ? "SUCCEEDED" : "FAILED";
  return {
    runId,
    outcome,
    actions: results,
    recoveriesUsed: run.recoveriesUsed,
    totalMs: Math.round(performance.now() - t0),
    startedAt,
    finalUrl: redactUrl(page.url()),
  };
}

const round = (x: number) => Math.round(x * 1000) / 1000;

