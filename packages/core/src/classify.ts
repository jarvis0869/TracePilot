import type { Page } from "playwright";

export const FAILURE_CLASSES = [
  "SELECTOR_MISSING", // preferred locator matches nothing, even after the DOM settles
  "SELECTOR_AMBIGUOUS", // preferred locator matches more than one element
  "IDENTITY_MISMATCH", // preferred locator matches, but not the element the contract describes
  "DELAYED_RENDER", // locator matched only after the DOM settled
  "DETACHED", // element detached between resolution and action
  "NOT_ACTIONABLE", // element exists but is hidden, disabled, or covered
  "NAVIGATION_TIMEOUT",
  "NETWORK_FAILURE",
  "PRECONDITION_FAILED", // application not in the expected state before acting
  "UNVERIFIED_COMPLETION", // action dispatched, postconditions not observed
  "UNKNOWN",
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** Whether the action may have reached the application. */
export type Dispatch = "not-dispatched" | "maybe-dispatched" | "dispatched";

export interface Failure {
  cls: FailureClass;
  message: string;
  dispatch: Dispatch;
  /** Number of elements the preferred locator matched at classification time. */
  matchCount?: number;
}

export function firstLine(e: unknown): string {
  return String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 300);
}

/**
 * Classify an error thrown by a Playwright action. Playwright's call log tells
 * us whether the input event was dispatched: actionability waits come before
 * "performing <x> action", so a timeout without that line means no dispatch.
 */
export function classifyActionError(e: unknown): Failure {
  const msg = String((e as Error)?.message ?? e);
  const first = firstLine(e);
  const dispatched = /performing (click|fill|select|tap|press) action|action done|selectOption action done/i.test(msg);
  const dispatch: Dispatch = dispatched ? "maybe-dispatched" : "not-dispatched";
  if (/net::ERR_|ERR_CONNECTION|ERR_INTERNET|ECONNREFUSED/i.test(msg)) return { cls: "NETWORK_FAILURE", message: first, dispatch };
  if (/page\.goto: Timeout|Navigation timeout|waiting for navigation/i.test(msg))
    return { cls: "NAVIGATION_TIMEOUT", message: first, dispatch };
  if (/not attached to the DOM|element was detached|Element is not attached/i.test(msg)) return { cls: "DETACHED", message: first, dispatch };
  if (/strict mode violation/i.test(msg)) return { cls: "SELECTOR_AMBIGUOUS", message: first, dispatch: "not-dispatched" };
  if (/not visible|not enabled|not stable|intercepts pointer events|outside of the viewport|element is disabled|not editable/i.test(msg))
    return { cls: "NOT_ACTIONABLE", message: first, dispatch };
  if (/Timeout .* exceeded/i.test(msg)) return { cls: dispatched ? "UNVERIFIED_COMPLETION" : "SELECTOR_MISSING", message: first, dispatch };
  return { cls: "UNKNOWN", message: first, dispatch };
}

/**
 * Wait until no DOM mutations are observed for `quietMs`, or `maxMs` passes.
 * Event-driven (MutationObserver), not a fixed sleep.
 */
export async function waitForDomQuiet(page: Page, quietMs = 250, maxMs = 1500): Promise<{ settled: boolean; ms: number }> {
  const t0 = performance.now();
  const settled = (await page
    .evaluate(
      `new Promise((resolve) => {
        let timer = setTimeout(() => { obs.disconnect(); resolve(true); }, ${quietMs});
        const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => { obs.disconnect(); resolve(true); }, ${quietMs}); });
        obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        setTimeout(() => { obs.disconnect(); resolve(false); }, ${maxMs});
      })`,
    )
    .catch(() => false)) as boolean;
  return { settled, ms: Math.round(performance.now() - t0) };
}

/**
 * Wait for the DOM to change at all, then for it to be quiet for quietMs.
 * Resolves { changed: false } if nothing changes within maxMs.
 * Event-driven (MutationObserver); used to re-observe when the page may still be rendering.
 */
export async function waitForDomChange(page: Page, maxMs = 1500, quietMs = 150): Promise<{ changed: boolean; ms: number }> {
  const t0 = performance.now();
  // A string expression, like waitForDomQuiet: a function argument would be serialized with
  // build-tool helpers (e.g. esbuild's __name) that do not exist inside the page.
  const max = Math.max(0, Math.round(maxMs));
  const quiet = Math.max(0, Math.round(quietMs));
  const changed = (await page
    .evaluate(
      `new Promise((resolve) => {
        let seen = false, timer;
        const done = (v) => { obs.disconnect(); clearTimeout(timer); clearTimeout(cap); resolve(v); };
        const obs = new MutationObserver(() => { seen = true; clearTimeout(timer); timer = setTimeout(() => done(true), ${quiet}); });
        obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        const cap = setTimeout(() => done(seen), ${max});
      })`,
    )
    .catch(() => false)) as boolean;
  return { changed, ms: Math.round(performance.now() - t0) };
}
