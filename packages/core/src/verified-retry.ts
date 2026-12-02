/**
 * EXPERIMENTAL (branch experimental/external-validation): verified-absence retry.
 *
 * The frozen policy abstains when a side-effecting action may have executed
 * but its effect is not observed. This layer adds one more step: it reloads
 * authoritative state from the server and checks two disjoint condition sets.
 *
 *   present: the intended effect is there          -> SUCCEEDED
 *   absent:  the pre-action state is still there   -> safe to retry the write
 *   neither: state cannot be determined            -> ABSTAINED (indeterminate)
 *
 * A retry happens only on positive evidence of absence, never on "not seen".
 * Retries are bounded. The engine itself is unchanged.
 */
import type { Page } from "playwright";
import { checkConditions } from "./conditions.js";
import type { ActionContract, Condition } from "./contract.js";
import { runWorkflow, type EngineOptions, type RunResult } from "./engine.js";

export interface AuthoritativeCheck {
  /** URL to load fresh from the server before checking. */
  url: string;
  present: Condition[];
  absent: Condition[];
  timeoutMs?: number;
}

export interface VerifiedRetryResult {
  outcome: "SUCCEEDED" | "ABSTAINED" | "FAILED";
  indeterminate: boolean;
  attempts: RunResult[];
  checks: { attempt: number; loaded: boolean; present: boolean; absent: boolean }[];
  retries: number;
  reason: string;
}

export async function runWithVerifiedRetry(
  page: Page,
  runId: string,
  write: ActionContract[],
  check: AuthoritativeCheck,
  opts: EngineOptions & { maxRetries?: number } = {},
): Promise<VerifiedRetryResult> {
  const maxRetries = Math.min(opts.maxRetries ?? 2, 3);
  const attempts: RunResult[] = [];
  const checks: VerifiedRetryResult["checks"] = [];
  const t = check.timeoutMs ?? 3000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await runWorkflow(page, `${runId}-a${attempt}`, write, opts);
    attempts.push(res);
    const last = res.actions.filter((a) => a.outcome !== "SKIPPED").at(-1);
    // A failure before the write was dispatched is not a side-effect question: stop.
    if (res.outcome === "FAILED" && !res.actions.some((a) => a.risk === "side-effecting" && a.executed))
      return { outcome: "FAILED", indeterminate: false, attempts, checks, retries: attempt, reason: `write not executed: ${last?.reason ?? "unknown"}` };

    // Authoritative re-read from a fresh page load.
    let loaded = true;
    try {
      const r = await page.goto(check.url, { waitUntil: "domcontentloaded", timeout: 10_000 });
      loaded = !!r && r.ok();
    } catch {
      loaded = false;
    }
    // Evaluate both sets concurrently and stop at the first one that holds.
    const { present, absent } = loaded ? await firstToHold(page, check, t) : { present: false, absent: false };
    checks.push({ attempt, loaded, present, absent });
    if (present) return { outcome: "SUCCEEDED", indeterminate: false, attempts, checks, retries: attempt, reason: attempt ? `effect verified after ${attempt} retr${attempt > 1 ? "ies" : "y"}` : "effect verified" };
    if (!absent) return { outcome: "ABSTAINED", indeterminate: true, attempts, checks, retries: attempt, reason: "effect neither present nor provably absent after re-read" };
    if (attempt === maxRetries) break;
  }
  return { outcome: "FAILED", indeterminate: false, attempts, checks, retries: maxRetries, reason: "effect still absent after retry budget" };
}

/** Poll `present` and `absent` together until one holds or the timeout passes. */
async function firstToHold(page: Page, check: AuthoritativeCheck, timeoutMs: number): Promise<{ present: boolean; absent: boolean }> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const [p, a] = await Promise.all([checkConditions(page, check.present, 0), checkConditions(page, check.absent, 0)]);
    if (p.ok) return { present: true, absent: false };
    if (a.ok) return { present: false, absent: true };
    if (performance.now() >= deadline) return { present: false, absent: false };
    await new Promise((r) => setTimeout(r, 100));
  }
}
