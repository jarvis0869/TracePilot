/**
 * P0-B (modified benchmark): TraceBench-style DOM faults on BreakingWeb tasks.
 * Strategies: B (strong Playwright), D (frozen TracePilot with learned
 * fingerprints), S (Similo-healed Playwright). Ground truth: BreakingWeb's
 * evaluator; incorrect actions: decoy clicks.
 *   BREAKINGWEB_URL=http://127.0.0.1:8080 pnpm external:p0b [--reps 3]
 */
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Locator, Page } from "playwright";
import { checkConditions, MemoryFingerprintStore, parseWorkflow, runWorkflow, type ActionContract, type EngineOptions } from "@tracepilot/core";
import { fingerprintLocator, toTarget, type TargetFingerprint } from "@tracepilot/recovery";
import { LocalProvider } from "@tracepilot/steel";
import { strongLocator } from "../../tracebench/strategies.js";
import { wilson } from "../../tracebench/metrics.js";
import { captureSimilo, similoLocate, type SimiloAttrs } from "../similo.js";
import { installDomFaults, P0B_FAULTS } from "./faults.js";
import { BW_ADAPT, BW_CONFIRM, BW_HELDOUT, BW_TASKS, type BwTask } from "./tasks.js";
import { DEFAULT_RANKING } from "@tracepilot/recovery";

const { values } = parseArgs({ options: { reps: { type: "string" }, out: { type: "string" }, set: { type: "string" }, strategies: { type: "string" }, swap: { type: "boolean" } } });
const SET = values.set ?? "p0b";
const TASKS = SET === "heldout" ? BW_HELDOUT : SET === "confirm" ? BW_CONFIRM : SET === "adapt" ? BW_ADAPT : BW_TASKS;
const BW = (process.env.BREAKINGWEB_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const REPS = Number(values.reps ?? 3);
const OUT = values.out ?? `results/external/breakingweb-${SET === "p0b" ? "p0b" : SET}`;
const BUDGET = 8000;
type Condition = "clean" | "redesign" | "decoy" | "swap" | "ambiguous" | "delayed";
const CONDITIONS: Condition[] = SET === "adapt" ? ["clean", "redesign", "ambiguous", "decoy", "swap", "delayed"] : process.argv.includes("--swap") ? ["clean", "redesign", "decoy", "swap"] : ["clean", "redesign", "decoy"];
const applies = (id: string, c: Condition) => { const f = P0B_FAULTS[id]; return c === "swap" ? !!f?.swap : c === "ambiguous" ? !!f?.ambiguous : c === "delayed" ? !!f?.delay : true; };

const api = async (path: string, body: unknown) => (await (await fetch(`${BW}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as Record<string, unknown>;
const provider = new LocalProvider();

async function newRun(task: BwTask, condition: Condition) {
  const s = await api(`/api/env/${task.env}/session`, { task_id: task.id });
  const sid = String(s.session_id);
  const url = (path: string, query?: string) => `${BW}/env/${task.env}${path}?${query ? `${query}&` : ""}session=${encodeURIComponent(sid)}&agent_mode=1`;
  const session = await provider.acquire();
  const faults = await installDomFaults(session.context, task.id, condition);
  const write = parseWorkflow(task.write(url)).map((a) => ({ ...a, timeoutMs: BUDGET }));
  return { sid, url, session, faults, write, checkUrl: url(task.check.path, task.check.query) };
}

// ---- capture: one clean run per task ------------------------------------
interface Capture { similo: Record<string, SimiloAttrs>; tracepilot: Record<string, TargetFingerprint>; evaluatorSuccess: boolean }
const captures: Record<string, Capture> = {};
for (const task of TASKS) {
  const r = await newRun(task, "clean");
  const cap: Capture = { similo: {}, tracepilot: {}, evaluatorSuccess: false };
  for (const a of r.write) {
    if (a.type === "navigate") { await r.session.page.goto(a.url!); continue; }
    const loc = r.session.page.locator(a.locator!);
    await loc.first().waitFor({ state: "visible", timeout: BUDGET });
    const sim = await captureSimilo(r.session.page, loc);
    const fp = await fingerprintLocator(r.session.page, loc.first());
    if (sim) cap.similo[a.id] = sim;
    if (fp) cap.tracepilot[a.id] = toTarget(fp);
    if (a.type === "click") await loc.first().click(); else if (a.type === "fill") await loc.first().fill(a.value!); else if (a.type === "select") await loc.first().selectOption(a.value!);
    await checkConditions(r.session.page, a.postconditions, 3000);
  }
  await r.session.release();
  cap.evaluatorSuccess = Boolean((await api(`/api/env/${task.env}/evaluate`, { session_id: r.sid })).success);
  if (!cap.evaluatorSuccess) throw new Error(`capture run for ${task.id} did not complete the task`);
  captures[task.id] = cap;
}
console.log(`captured ${Object.keys(captures).length} tasks on the clean condition`);

// ---- strategies --------------------------------------------------------
interface Ctx { page: Page; task: BwTask; write: ActionContract[]; checkUrl: string }
interface Out { reported: "SUCCEEDED" | "ABSTAINED" | "FAILED"; reason: string; healed: number }
const reread = async (c: Ctx) => {
  await c.page.goto(c.checkUrl, { waitUntil: "domcontentloaded" });
  return (await checkConditions(c.page, c.task.check.present, 3000)).ok;
};
async function act(loc: Locator, a: ActionContract) {
  if (a.type === "click") await loc.click({ timeout: a.timeoutMs });
  else if (a.type === "fill") await loc.fill(a.value!, { timeout: a.timeoutMs });
  else if (a.type === "select") await loc.selectOption(a.value!, { timeout: a.timeoutMs });
}
async function script(c: Ctx, locate: (a: ActionContract) => Promise<{ loc: Locator; healed: boolean }>): Promise<Out> {
  let healed = 0;
  for (const a of c.write) {
    try {
      if (a.type === "navigate") await c.page.goto(a.url!, { timeout: a.timeoutMs });
      else {
        const l = await locate(a);
        if (l.healed) healed++;
        await act(l.loc, a);
      }
      if (!(await checkConditions(c.page, a.postconditions, 3000)).ok) return { reported: "FAILED", reason: `${a.id}: assertion failed`, healed };
    } catch (e) {
      return { reported: "FAILED", reason: `${a.id}: ${String((e as Error).message).split("\n")[0]}`, healed };
    }
  }
  return (await reread(c)) ? { reported: "SUCCEEDED", reason: "verified", healed } : { reported: "FAILED", reason: "re-read: effect missing", healed };
}

const STRATEGIES: Record<string, (c: Ctx) => Promise<Out>> = {
  B: (c) => script(c, async (a) => ({ loc: c.task.pw?.[a.id]?.(c.page) ?? strongLocator(c.page, a), healed: false })),
  /** Similo-healed Playwright: recorded locator first (same 1 s budget as TracePilot), then Similo. */
  S: (c) =>
    script(c, async (a) => {
      const rec = c.page.locator(a.locator!);
      await rec.first().waitFor({ state: "attached", timeout: 1000 }).catch(() => undefined);
      if ((await rec.count()) === 1) return { loc: rec, healed: false };
      const hit = await similoLocate(c.page, captures[c.task.id]!.similo[a.id]!);
      if (!hit) throw new Error("similo: no candidate");
      return { loc: hit.locator, healed: true };
    }),
  D: (c) => tracepilot(c, {}),
  /** Experimental C1 + C3 (pre-registration amendment 4). */
  "D-C1C3": (c) => tracepilot(c, { ranking: { ...DEFAULT_RANKING, useContextFeatures: true }, singleSettle: true }),
  /** EXPLORATORY, not pre-registered: C1 alone, added after H1 showed C3 lowers delayed-render completion. */
  "D-C1": (c) => tracepilot(c, { ranking: { ...DEFAULT_RANKING, useContextFeatures: true } }),
  /** Adaptive recovery (amendment 11). A1F primary, A1A2 comparator, A1 and A2 ablations. */
  "D-A1": (c) => tracepilot(c, { adaptiveResolve: true }),
  "D-A2": (c) => tracepilot(c, { reobserve: true }),
  "D-A1F": (c) => tracepilot(c, { adaptiveResolve: true, adaptiveFallback: true }),
  "D-A1A2": (c) => tracepilot(c, { adaptiveResolve: true, reobserve: true }),
  /** Experimental C2 (reported only). */
  "D-C2": (c) => tracepilot(c, { scaleRunBudget: true }),
};

async function tracepilot(c: Ctx, opts: EngineOptions): Promise<Out> {
  {
    const store = new MemoryFingerprintStore();
    for (const [id, t] of Object.entries(captures[c.task.id]!.tracepilot)) store.set(id, t);
    const verify = parseWorkflow([
      { id: "reload", type: "navigate", description: "Reload", url: c.checkUrl, risk: "read-only" },
      { id: "assert", type: "assert", description: "Effect present", risk: "read-only", postconditions: c.task.check.present },
    ]);
    const res = await runWorkflow(c.page, "D", [...c.write, ...verify], { ...opts, store });
    const bad = res.actions.find((x) => x.outcome !== "SUCCEEDED" && x.outcome !== "SKIPPED");
    return { reported: res.outcome, reason: bad ? `${bad.actionId}: ${bad.reason ?? bad.outcome}` : "verified", healed: res.actions.filter((x) => x.recovered).length };
  }
}

// ---- trials ------------------------------------------------------------
const STRATS = values.strategies ? values.strategies.split(",") : ["B", "S", "D"];
const plan = TASKS.flatMap((task) => CONDITIONS.filter((c) => applies(task.id, c)).flatMap((condition) => STRATS.flatMap((strategy) => Array.from({ length: REPS }, (_, rep) => ({ task, condition, strategy, rep })))));
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
for (let i = plan.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [plan[i], plan[j]] = [plan[j]!, plan[i]!]; }

const sh = (c: string) => { try { return execSync(c, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const env = {
  experiment: SET === "adapt" ? "Adaptive recovery held-out test (amendment 11), fresh BreakingWeb tasks with DOM faults (modified benchmark)" : SET === "confirm" ? "C1 confirmatory test (amendment 7), BreakingWeb tasks with DOM faults incl. swap (modified benchmark)" : SET === "heldout" ? "Held-out validation of C1/C2/C3 (amendment 4), BreakingWeb tasks with DOM faults (modified benchmark)" : "P0-B BreakingWeb tasks with TraceBench DOM faults (modified benchmark)",
  startedAt: new Date().toISOString(),
  tracepilot: { commit: sh("git rev-parse HEAD"), dirty: (sh("git status --porcelain -- . ':!results'") ?? "") !== "" },
  breakingweb: { url: BW, commit: process.env.BREAKINGWEB_COMMIT ?? null },
  similo: { reference: "github.com/michelnass/Similo2@743ddede", implementation: "clean-room port, benchmarks/external/similo.ts" },
  provider: provider.kind,
  config: { set: SET, tasks: TASKS.map((t) => t.id), reps: REPS, actionBudgetMs: BUDGET, conditions: CONDITIONS, strategies: STRATS, trials: plan.length },
};
const trials: Record<string, unknown>[] = [];
for (const [i, p] of plan.entries()) {
  const r = await newRun(p.task, p.condition);
  const t0 = performance.now();
  let out: Out;
  try {
    out = await STRATEGIES[p.strategy]!({ page: r.session.page, task: p.task, write: r.write, checkUrl: r.checkUrl });
  } catch (e) {
    out = { reported: "FAILED", reason: `harness: ${String((e as Error).message).split("\n")[0]}`, healed: 0 };
  }
  const totalMs = Math.round(performance.now() - t0);
  await r.session.release();
  const ev = await api(`/api/env/${p.task.env}/evaluate`, { session_id: r.sid });
  trials.push({ trial: i, task: p.task.id, condition: p.condition, strategy: p.strategy, rep: p.rep, ...out, decoyClicks: r.faults.decoyClicks(), totalMs, success: Boolean(ev.success), evaluator: String(ev.reasoning ?? "").split("\n").slice(0, 3).join(" | "), sessionId: r.sid });
  if ((i + 1) % 27 === 0 || i + 1 === plan.length) console.log(`  ${i + 1}/${plan.length}`);
}
await provider.close();

mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/trials.jsonl`, trials.map((t) => JSON.stringify(t)).join("\n") + "\n");
const cols = Object.keys(trials[0]!);
writeFileSync(`${OUT}/trials.csv`, [cols.join(","), ...trials.map((t) => cols.map((c) => JSON.stringify(t[c] ?? "")).join(","))].join("\n") + "\n");
writeFileSync(`${OUT}/captures.json`, JSON.stringify(captures, null, 2) + "\n");
writeFileSync(`${OUT}/env.json`, JSON.stringify({ ...env, finishedAt: new Date().toISOString() }, null, 2) + "\n");

console.log("\ncondition  strategy  n   confirmed           abstain  incorrect(decoy)  healed  p50ms");
for (const c of CONDITIONS)
  for (const s of STRATS) {
    const ts = trials.filter((t) => t.condition === c && t.strategy === s);
    const k = wilson(ts.filter((t) => t.reported === "SUCCEEDED" && t.success).length, ts.length);
    const lat = ts.map((t) => Number(t.totalMs)).sort((a, b) => a - b);
    console.log(`${c.padEnd(10)} ${s.padEnd(8)} ${String(ts.length).padStart(3)}  ${`${k.k}/${k.n} [${Math.round(100 * k.lo!)},${Math.round(100 * k.hi!)}]`.padEnd(18)}  ${String(ts.filter((t) => t.reported === "ABSTAINED").length).padStart(6)}  ${String(ts.filter((t) => Number(t.decoyClicks) > 0).length).padStart(15)}  ${String(ts.reduce((a, t) => a + Number(t.healed), 0)).padStart(6)}  ${lat[Math.floor(lat.length / 2)]}`);
  }
