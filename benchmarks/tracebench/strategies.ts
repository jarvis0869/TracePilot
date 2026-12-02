import type { Locator, Page } from "playwright";
import { DEFAULT_RANKING } from "@tracepilot/recovery";
import { checkConditions, MemoryFingerprintStore, runWorkflow, type ActionContract, type EngineOptions } from "@tracepilot/core";

/**
 * Execution strategies under test. Every strategy receives the same action
 * contracts, the same per-action time budget, and the same postcondition
 * assertions (web-first, polled). They differ only in how they locate
 * elements and whether they recover.
 */
export interface StrategyResult {
  /** What the strategy itself reports. */
  reported: "SUCCEEDED" | "ABSTAINED" | "FAILED";
  indeterminate: boolean;
  recoveriesAttempted: number;
  recoveriesSucceeded: number;
  recoveryMs: number;
  failedAction?: string;
  reason?: string;
}

export type Strategy = (page: Page, actions: ActionContract[], taskId?: string) => Promise<StrategyResult>;

/** Shared one-shot executor for the Playwright baselines. */
async function playwrightScript(page: Page, actions: ActionContract[], locate: (page: Page, a: ActionContract) => Locator): Promise<StrategyResult> {
  for (const a of actions) {
    try {
      const timeout = a.timeoutMs;
      if (a.type === "navigate") await page.goto(a.url!, { waitUntil: "domcontentloaded", timeout });
      else {
        const loc = locate(page, a);
        if (a.type === "click") await loc.click({ timeout });
        else if (a.type === "fill") await loc.fill(a.value!, { timeout });
        else if (a.type === "select") await loc.selectOption(a.value!, { timeout });
        else if (a.type === "read") await loc.textContent({ timeout });
      }
      const post = await checkConditions(page, a.postconditions, Math.min(5000, a.timeoutMs), a.evidence);
      if (!post.ok) return { reported: "FAILED", indeterminate: false, recoveriesAttempted: 0, recoveriesSucceeded: 0, recoveryMs: 0, failedAction: a.id, reason: "assertion failed" };
    } catch (e) {
      return {
        reported: "FAILED",
        indeterminate: false,
        recoveriesAttempted: 0,
        recoveriesSucceeded: 0,
        recoveryMs: 0,
        failedAction: a.id,
        reason: String((e as Error).message).split("\n")[0],
      };
    }
  }
  return { reported: "SUCCEEDED", indeterminate: false, recoveriesAttempted: 0, recoveriesSucceeded: 0, recoveryMs: 0 };
}

/** A. Conventional Playwright: the recorded CSS selectors. */
export const cssPlaywright: Strategy = (page, actions) => playwrightScript(page, actions, (p, a) => p.locator(a.locator!));

type Role = Parameters<Page["getByRole"]>[0];

/**
 * B. Strong Playwright, written as the Playwright docs recommend:
 * user-facing locators (getByRole / getByLabel), scoped to the landmark,
 * dialog or group the element lives in, with auto-waiting and web-first
 * assertions. Default (substring, case-insensitive) name matching.
 */
export function strongLocator(page: Page, a: ActionContract): Locator {
  const t = a.target!;
  const scope: Page | Locator = t.container && t.containerRole ? page.getByRole(t.containerRole as Role, { name: t.container }) : page;
  if (t.testId) return scope.getByTestId(t.testId);
  if (t.label && (t.role === "textbox" || t.role === "combobox")) return scope.getByLabel(t.label);
  return scope.getByRole(t.role as Role, { name: t.name! });
}
export const strongPlaywright: Strategy = (page, actions) => playwrightScript(page, actions, strongLocator);

/** D. TracePilot with options (full system or an ablation). */
export function tracepilot(opts: EngineOptions = {}, mapActions: (a: ActionContract) => ActionContract = (a) => a, learned?: Map<string, MemoryFingerprintStore>): Strategy {
  return async (page, actions, taskId) => {
    // Learned fingerprints: a fresh copy of the store learned on one clean run per task.
    let store: MemoryFingerprintStore | undefined;
    if (learned && taskId) {
      store = new MemoryFingerprintStore();
      for (const [k, v] of learned.get(taskId)?.entries() ?? []) store.set(k, v);
    }
    const res = await runWorkflow(page, "bench", actions.map(mapActions), { ...opts, ...(store ? { store } : {}) });
    const recs = res.actions.flatMap((a) => a.recovery).filter((r) => r.strategy !== "none");
    const bad = res.actions.find((a) => a.outcome !== "SUCCEEDED" && a.outcome !== "SKIPPED");
    return {
      reported: res.outcome,
      indeterminate: res.actions.some((a) => a.indeterminate),
      recoveriesAttempted: recs.filter((r) => r.chosen || r.strategy === "re-execute").length,
      recoveriesSucceeded: recs.filter((r) => r.result === "recovered").length,
      recoveryMs: res.actions.reduce((s, a) => s + a.timings.recoveryMs, 0),
      ...(bad ? { failedAction: bad.actionId, ...(bad.reason ? { reason: bad.reason } : {}) } : {}),
    };
  };
}

export const STRATEGIES: Record<string, Strategy> = {
  "A-css": cssPlaywright,
  "B-strong": strongPlaywright,
  "D-tracepilot": tracepilot(),
};

/** Ablations. Unsafe variants run only against the synthetic fixture site. */
export const ABLATIONS: Record<string, Strategy> = {
  "D-full": tracepilot(),
  "D-no-semantic": tracepilot({ ranking: { ...DEFAULT_RANKING, useSemanticFeatures: false } }),
  "D-no-context": tracepilot({ ranking: { ...DEFAULT_RANKING, useContainer: false } }),
  "D-no-margin": tracepilot({ ranking: { ...DEFAULT_RANKING, useMargin: false } }),
  "D-no-postconditions": tracepilot({ verifyPostconditions: false }),
  // Treat every action as safely repeatable: removes the side-effect-aware policy.
  "D-no-side-effect-policy": tracepilot({ policy: { sideEffectScoreBonus: 0, runRecoveryBudget: 5 } }, (a) => ({ ...a, risk: "idempotent" })),
  "D-no-recovery": tracepilot({ recoveryEnabled: false }),
};

/** Held-out validation of experimental changes (pre-registration amendment 4). */
export const GENERALIZATION: Record<string, Strategy> = {
  "D-tracepilot": tracepilot(),
  "D-C1C3": tracepilot({ ranking: { ...DEFAULT_RANKING, useContextFeatures: true }, singleSettle: true }),
  "D-C2": tracepilot({ scaleRunBudget: true }),
};

/** C1 confirmatory (amendment 7): learned fingerprints so C1 is active. Filled by run.ts before trials. */
export const LEARNED = new Map<string, MemoryFingerprintStore>();
export const CONFIRM_C1: Record<string, Strategy> = {
  "D-learned": tracepilot({}, undefined, LEARNED),
  "D-C1-learned": tracepilot({ ranking: { ...DEFAULT_RANKING, useContextFeatures: true } }, undefined, LEARNED),
};

/** Adaptive recovery (amendment 11). Each option alone and both together. */
export const ADAPTIVE: Record<string, Strategy> = {
  D: tracepilot(),
  "D-A1": tracepilot({ adaptiveResolve: true }),
  "D-A2": tracepilot({ reobserve: true }),
  "D-A1A2": tracepilot({ adaptiveResolve: true, reobserve: true }),
  "D-A1F": tracepilot({ adaptiveResolve: true, adaptiveFallback: true }),
};
