/**
 * P0-A: scripted replay on BreakingWeb (unmodified faults).
 *   BREAKINGWEB_URL=http://127.0.0.1:8080 pnpm external:p0a [--reps 5] [--concurrency 2] [--out DIR]
 * Ground truth: BreakingWeb's own evaluator (POST /api/env/<env>/evaluate).
 * Requires a running BreakingWeb checkout at the pinned commit (see docs/external/REPRODUCE.md).
 */
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { parseArgs } from "node:util";
import type { Locator, Page } from "playwright";
import { checkConditions, parseWorkflow, runWithVerifiedRetry, runWorkflow, type ActionContract } from "@tracepilot/core";
import { LocalProvider, providerFromEnv, type BrowserProvider } from "@tracepilot/steel";
import { strongLocator } from "../../tracebench/strategies.js";
import { BW_TASKS, type BwTask } from "./tasks.js";
import { wilson } from "../../tracebench/metrics.js";

const { values } = parseArgs({ options: { reps: { type: "string" }, concurrency: { type: "string" }, out: { type: "string" }, tasks: { type: "string" }, strategies: { type: "string" } } });
const BW = (process.env.BREAKINGWEB_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const REPS = Number(values.reps ?? 5);
const CONC = Number(values.concurrency ?? 2);
const OUT = values.out ?? "results/external/breakingweb-p0a";
const ACTION_BUDGET = 8000;

const api = async (path: string, body: unknown) => {
  const r = await fetch(`${BW}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json() as Promise<Record<string, unknown>>;
};

type Reported = "SUCCEEDED" | "ABSTAINED" | "FAILED";
interface Outcome { reported: Reported; indeterminate: boolean; writes: number; retries: number; reason: string }
type Ctx = { page: Page; task: BwTask; write: ActionContract[]; checkUrl: string };

/** Authoritative re-read shared by every strategy. */
async function present(c: Ctx): Promise<boolean> {
  await c.page.goto(c.checkUrl, { waitUntil: "domcontentloaded", timeout: 10_000 });
  return (await checkConditions(c.page, c.task.check.present, 3000)).ok;
}

/** One strong-Playwright pass over the write actions. Returns null on success, else the reason. */
async function playwrightPass(c: Ctx): Promise<{ reason: string | null; dispatched: boolean }> {
  let dispatched = false;
  for (const a of c.write) {
    try {
      if (a.type === "navigate") await c.page.goto(a.url!, { waitUntil: "domcontentloaded", timeout: a.timeoutMs });
      else {
        const loc: Locator = c.task.pw?.[a.id]?.(c.page) ?? strongLocator(c.page, a);
        if (a.type === "click") await loc.click({ timeout: a.timeoutMs });
        else if (a.type === "fill") await loc.fill(a.value!, { timeout: a.timeoutMs });
        else if (a.type === "select") await loc.selectOption(a.value!, { timeout: a.timeoutMs });
        if (a.risk === "side-effecting") dispatched = true;
      }
      const post = await checkConditions(c.page, a.postconditions, 3000, a.evidence);
      if (!post.ok) return { reason: `${a.id}: assertion failed`, dispatched };
    } catch (e) {
      return { reason: `${a.id}: ${String((e as Error).message).split("\n")[0]}`, dispatched };
    }
  }
  return { reason: null, dispatched };
}

const STRATEGIES: Record<string, (c: Ctx) => Promise<Outcome>> = {
  async B(c) {
    const r = await playwrightPass(c);
    if (r.reason) return { reported: "FAILED", indeterminate: false, writes: r.dispatched ? 1 : 0, retries: 0, reason: r.reason };
    return (await present(c)) ? { reported: "SUCCEEDED", indeterminate: false, writes: 1, retries: 0, reason: "verified" } : { reported: "FAILED", indeterminate: false, writes: 1, retries: 0, reason: "re-read: effect missing" };
  },
  /** Blind retry: repeat the whole write when the UI assertion or the re-read fails. */
  async "B-retry"(c) {
    let writes = 0;
    let last = "";
    for (let i = 0; i <= 2; i++) {
      const r = await playwrightPass(c);
      if (r.dispatched) writes++;
      if (!r.reason && (await present(c))) return { reported: "SUCCEEDED", indeterminate: false, writes, retries: i, reason: i ? `verified after ${i} retries` : "verified" };
      last = r.reason ?? "re-read: effect missing";
    }
    return { reported: "FAILED", indeterminate: false, writes, retries: 2, reason: last };
  },
  /** Frozen TracePilot: write actions, then a fresh load and a read-only assert. */
  async D(c) {
    const verify = parseWorkflow([
      { id: "reload", type: "navigate", description: "Reload authoritative state", url: c.checkUrl, risk: "read-only" },
      { id: "assert", type: "assert", description: "Effect is present", risk: "read-only", postconditions: c.task.check.present },
    ]);
    const res = await runWorkflow(c.page, "D", [...c.write, ...verify]);
    const bad = res.actions.find((a) => a.outcome !== "SUCCEEDED" && a.outcome !== "SKIPPED");
    return {
      reported: res.outcome,
      indeterminate: res.actions.some((a) => a.indeterminate),
      writes: res.actions.filter((a) => a.risk === "side-effecting" && a.executed).length,
      retries: res.recoveriesUsed,
      reason: bad ? `${bad.actionId}: ${bad.reason ?? bad.outcome}` : "verified",
    };
  },
  /** Experimental: TracePilot + verified-absence retry. */
  async "D+"(c) {
    const r = await runWithVerifiedRetry(c.page, "Dplus", c.write, { url: c.checkUrl, present: c.task.check.present, absent: c.task.check.absent }, { maxRetries: 2 });
    const writes = r.attempts.reduce((s, a) => s + a.actions.filter((x) => x.risk === "side-effecting" && x.executed).length, 0);
    return { reported: r.outcome, indeterminate: r.indeterminate, writes, retries: r.retries, reason: r.reason };
  },
};

// ---- plan (seeded shuffle so no strategy always runs first) --------------
const pick = (all: string[], v?: string) => (v ? v.split(",") : all);
const tasks = BW_TASKS.filter((t) => pick(BW_TASKS.map((x) => x.id), values.tasks).includes(t.id));
const strategies = pick(Object.keys(STRATEGIES), values.strategies);
const plan = tasks.flatMap((task) => ["clean", "intervention"].flatMap((condition) => strategies.flatMap((strategy) => Array.from({ length: REPS }, (_, rep) => ({ task, condition, strategy, rep })))));
let seed = 20261202;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
for (let i = plan.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [plan[i], plan[j]] = [plan[j]!, plan[i]!];
}

const sh = (c: string) => { try { return execSync(c, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const health = await fetch(`${BW}/health`).then((r) => r.json()).catch(() => null);
if (!health) throw new Error(`BreakingWeb is not reachable at ${BW}. See docs/external/REPRODUCE.md.`);
const providers: BrowserProvider[] = await Promise.all(Array.from({ length: CONC }, () => providerFromEnv()));
const env = {
  experiment: "P0-A BreakingWeb scripted replay, unmodified faults",
  startedAt: new Date().toISOString(),
  tracepilot: { commit: sh("git rev-parse HEAD"), dirty: (sh("git status --porcelain -- . ':!results'") ?? "") !== "" },
  breakingweb: { url: BW, health, commit: process.env.BREAKINGWEB_COMMIT ?? null },
  provider: providers[0]!.kind,
  node: process.version,
  hardware: { cpus: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30) },
  config: { reps: REPS, concurrency: CONC, actionBudgetMs: ACTION_BUDGET, tasks: tasks.map((t) => t.id), strategies, trials: plan.length },
};
console.log(`P0-A: ${plan.length} trials, provider ${env.provider}, BreakingWeb ${JSON.stringify(health)}`);

const trials: Record<string, unknown>[] = [];
let next = 0;
await Promise.all(
  providers.map(async (provider, w) => {
    for (;;) {
      const i = next++;
      const p = plan[i];
      if (!p) return;
      const { task } = p;
      const s = await api(`/api/env/${task.env}/session`, { task_id: task.id, ...(p.condition === "intervention" ? { variant_filename: task.variant } : {}) });
      const sid = String(s.session_id);
      const url = (path: string, query?: string) => `${BW}/env/${task.env}${path}?${query ? `${query}&` : ""}session=${encodeURIComponent(sid)}&agent_mode=1`;
      const write = parseWorkflow(task.write(url)).map((a) => ({ ...a, timeoutMs: ACTION_BUDGET }));
      const session = await provider.acquire();
      const t0 = performance.now();
      let out: Outcome;
      let records: number | null = null;
      try {
        out = await STRATEGIES[p.strategy]!({ page: session.page, task, write, checkUrl: url(task.check.path, task.check.query) });
      } catch (e) {
        out = { reported: "FAILED", indeterminate: false, writes: 0, retries: 0, reason: `harness: ${String((e as Error).message).split("\n")[0]}` };
      }
      const totalMs = Math.round(performance.now() - t0);
      try {
        if (task.records) {
          await session.page.goto(url(task.records.path, task.records.query), { waitUntil: "domcontentloaded" });
          await session.page.waitForTimeout(500);
          records = await session.page.locator(task.records.selector).count();
        }
      } finally {
        await session.release();
      }
      const ev = await api(`/api/env/${task.env}/evaluate`, { session_id: sid });
      trials.push({
        trial: i, task: task.id, env: task.env, condition: p.condition, fault: p.condition === "clean" ? "" : task.fault, strategy: p.strategy, rep: p.rep,
        ...out, totalMs, success: Boolean(ev.success), score: Number(ev.score ?? 0), records,
        evaluator: String(ev.reasoning ?? "").split("\n").slice(0, 4).join(" | "), sessionId: sid, worker: w,
      });
      if (trials.length % 20 === 0 || trials.length === plan.length) console.log(`  ${trials.length}/${plan.length}`);
    }
  }),
);
await Promise.all(providers.map((p) => (p as LocalProvider).close?.()));
trials.sort((a, b) => Number(a.trial) - Number(b.trial));

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/trials.jsonl`, trials.map((t) => JSON.stringify(t)).join("\n") + "\n");
const cols = Object.keys(trials[0]!);
writeFileSync(`${OUT}/trials.csv`, [cols.join(","), ...trials.map((t) => cols.map((c) => JSON.stringify(t[c] ?? "")).join(","))].join("\n") + "\n");
writeFileSync(`${OUT}/env.json`, JSON.stringify({ ...env, finishedAt: new Date().toISOString() }, null, 2) + "\n");

console.log("\ncondition     strategy   n   confirmed            verified   silent  abstain  dup>1  p50ms");
for (const condition of ["clean", "intervention"])
  for (const s of strategies) {
    const ts = trials.filter((t) => t.condition === condition && t.strategy === s);
    const conf = wilson(ts.filter((t) => t.reported === "SUCCEEDED" && t.success).length, ts.length);
    const lat = ts.map((t) => Number(t.totalMs)).sort((a, b) => a - b);
    console.log(
      `${condition.padEnd(13)} ${s.padEnd(9)} ${String(ts.length).padStart(3)}  ${`${conf.k}/${conf.n} [${Math.round(100 * conf.lo!)},${Math.round(100 * conf.hi!)}]`.padEnd(20)} ${String(ts.filter((t) => t.success).length).padStart(4)}   ${String(ts.filter((t) => t.reported === "SUCCEEDED" && !t.success).length).padStart(5)}  ${String(ts.filter((t) => t.reported === "ABSTAINED").length).padStart(7)}  ${String(ts.filter((t) => Number(t.records ?? 0) > 1).length).padStart(5)}  ${lat[Math.floor(lat.length / 2)]}`,
    );
  }
