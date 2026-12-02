import type { Page } from "playwright";
import type { Condition } from "./contract.js";

export interface ConditionResult {
  condition: Condition;
  ok: boolean;
  observed: string;
  ms: number;
}

const POLL_MS = [50, 100, 100, 200, 250];

/**
 * Web-first polling: re-evaluate the predicate until it holds or the deadline
 * passes. This waits for an observable state, it does not retry the action.
 */
async function poll(deadline: number, probe: () => Promise<[boolean, string]>): Promise<[boolean, string]> {
  let i = 0;
  let last: [boolean, string] = [false, "not evaluated"];
  for (;;) {
    try {
      last = await probe();
    } catch (e) {
      last = [false, `error: ${(e as Error).message.split("\n")[0]}`];
    }
    if (last[0] || performance.now() >= deadline) return last;
    const wait = Math.min(POLL_MS[Math.min(i++, POLL_MS.length - 1)]!, Math.max(0, deadline - performance.now()));
    await new Promise((r) => setTimeout(r, wait));
  }
}

export async function checkCondition(page: Page, c: Condition, timeoutMs: number): Promise<ConditionResult> {
  const t0 = performance.now();
  const deadline = t0 + timeoutMs;
  let res: [boolean, string];
  switch (c.kind) {
    case "url": {
      const re = new RegExp(c.matches);
      res = await poll(deadline, async () => [re.test(page.url()), redactUrl(page.url())]);
      break;
    }
    case "visible":
      res = await poll(deadline, async () => {
        const v = await page.locator(c.selector).first().isVisible();
        return [v, v ? "visible" : "not visible"];
      });
      break;
    case "hidden":
      res = await poll(deadline, async () => {
        const v = await page.locator(c.selector).first().isVisible();
        return [!v, v ? "visible" : "hidden"];
      });
      break;
    case "text":
      res = await poll(deadline, async () => {
        const loc = page.locator(c.selector).first();
        if ((await loc.count()) === 0) return [false, "no element"];
        const t = ((await loc.textContent({ timeout: 500 })) ?? "").replace(/\s+/g, " ").trim();
        const ok = (c.contains === undefined || t.includes(c.contains)) && (c.matches === undefined || new RegExp(c.matches).test(t));
        return [ok, JSON.stringify(t.slice(0, 120))];
      });
      break;
    case "value":
      res = await poll(deadline, async () => {
        const loc = page.locator(c.selector).first();
        if ((await loc.count()) === 0) return [false, "no element"];
        const v = await loc.inputValue({ timeout: 500 });
        return [v === c.equals, `value length ${v.length}`]; // never echo field contents
      });
      break;
    case "count":
      res = await poll(deadline, async () => {
        const n = await page.locator(c.selector).count();
        return [(c.min === undefined || n >= c.min) && (c.max === undefined || n <= c.max), `count ${n}`];
      });
      break;
  }
  return { condition: c, ok: res[0], observed: res[1], ms: Math.round(performance.now() - t0) };
}

/**
 * Evaluate conditions concurrently against a shared deadline.
 * mode 'all': every condition must hold. mode 'any': at least one.
 */
export async function checkConditions(
  page: Page,
  conditions: Condition[],
  timeoutMs: number,
  mode: "all" | "any" = "all",
): Promise<{ ok: boolean; results: ConditionResult[] }> {
  if (conditions.length === 0) return { ok: true, results: [] };
  const results = await Promise.all(conditions.map((c) => checkCondition(page, c, timeoutMs)));
  const ok = mode === "all" ? results.every((r) => r.ok) : results.some((r) => r.ok);
  return { ok, results };
}

/** Strip query strings and credentials from URLs before they reach traces. */
export function redactUrl(u: string): string {
  try {
    const url = new URL(u);
    url.username = "";
    url.password = "";
    const keep = new URLSearchParams();
    for (const [k] of url.searchParams) keep.set(k, "…");
    url.search = keep.toString() ? `?${keep.toString()}` : "";
    return url.toString();
  } catch {
    return "<unparseable url>";
  }
}
