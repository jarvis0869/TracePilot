/**
 * Threshold calibration sweep (pre-registration amendment 9).
 *
 * 1. Collect: run each faulted TraceBench trial once with permissive thresholds
 *    (minScore 0, minMargin 0, no side-effect bonus). Every other rule stays on,
 *    including the identity-evidence rule and hard constraints. Record each
 *    recovery decision (top score, margin, risk, decision) and ground truth.
 * 2. Replay: for a grid point (s, m), a recovery acts iff it acted in the
 *    permissive run, top score >= s (+0.10 if side-effecting) and margin >= m.
 *    If every recovery in a trial acts, execution is identical to the permissive
 *    run, so the recorded outcome holds. Otherwise the first refusing recovery
 *    abstains and the trial ends with no further action. The replay is exact.
 *
 *   tsx benchmarks/calibration/sweep.ts collect --split dev|holdout
 *   tsx benchmarks/calibration/sweep.ts report
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { CONDITIONS, conditionApplies, startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { parseWorkflow, runWorkflow } from "@tracepilot/core";
import { DEFAULT_RANKING } from "@tracepilot/recovery";
import { wilson } from "../tracebench/metrics.js";

const OUT = "results/calibration";
const FAULT_CONDITIONS = ["redesign", "reorder", "replacement", "decoy", "delayed"];
const SEEDS = [1212, 1313, 1414, 1515, 1616];
const S_GRID = [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75];
const M_GRID = [0, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2];
const BONUS = 0.1;
const DEFAULT = { s: 0.55, m: 0.1 };

export interface Event { action: string; risk: string; decision: string; abstainReason?: string; score?: number; margin?: number }
export interface Trial { task: string; split: string; condition: string; seed: number; reported: string; correct: boolean; incorrect: boolean; duplicate: boolean; events: Event[] }

async function collect(split: string) {
  mkdirSync(OUT, { recursive: true });
  const file = `${OUT}/${split}.jsonl`;
  if (existsSync(file)) throw new Error(`${file} exists; collected data is never overwritten`);
  const server = await startFixtureServer({ host: "127.0.0.1", port: 0 });
  const base = server.url.replace(/\/$/, "");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const tasks = TASKS.filter((t) => t.split === split);
  const rows: Trial[] = [];
  let i = 0;
  for (const t of tasks)
    for (const c of FAULT_CONDITIONS) {
      if (!conditionApplies(t.faults, c)) continue;
      for (const seed of SEEDS) {
        const run = `cal-${split}-${i++}`;
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        const actions = parseWorkflow(t.actions(`${base}${t.startPath}?run=${run}&fault=${CONDITIONS[c]}&seed=${seed}`));
        const res = await runWorkflow(page, run, actions, {
          ranking: { ...DEFAULT_RANKING, minScore: 0, minMargin: 0 },
          policy: { sideEffectScoreBonus: 0, runRecoveryBudget: 5 },
        });
        await page.waitForTimeout(300);
        await ctx.close();
        const v = t.validate(server.truth(run));
        const events: Event[] = res.actions.flatMap((a) =>
          a.recovery.filter((r) => r.ranking).map((r) => ({
            action: a.actionId,
            risk: a.risk,
            decision: r.ranking!.decision,
            ...(r.ranking!.abstainReason ? { abstainReason: r.ranking!.abstainReason } : {}),
            ...(r.ranking!.top[0] ? { score: r.ranking!.top[0].score } : {}),
            ...(r.ranking!.margin !== undefined ? { margin: r.ranking!.margin } : {}),
          })),
        );
        rows.push({ task: t.id, split, condition: c, seed, reported: res.outcome, correct: v.correct, incorrect: v.incorrect, duplicate: v.duplicate, events });
      }
    }
  await browser.close();
  await server.close();
  let commit = "unknown";
  let dirty = true;
  try {
    commit = execSync("git rev-parse HEAD").toString().trim();
    dirty = execSync("git status --porcelain").toString().trim() !== "";
  } catch {}
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  writeFileSync(`${OUT}/${split}.env.json`, JSON.stringify({ commit, dirty, seeds: SEEDS, conditions: FAULT_CONDITIONS, trials: rows.length }, null, 2));
  console.log(`${rows.length} trials -> ${file}`);
}

/** Outcome of one trial at grid point (s, m). */
export function replay(t: Trial, s: number, m: number) {
  for (const e of t.events) {
    if (e.decision !== "accept") return { completed: false, abstained: true, incorrect: false, silent: false };
    const need = s + (e.risk === "side-effecting" ? BONUS : 0);
    if ((e.score ?? 0) < need || (e.margin ?? 0) < m) return { completed: false, abstained: true, incorrect: false, silent: false };
  }
  return { completed: t.correct, abstained: t.reported === "ABSTAINED", incorrect: t.incorrect || t.duplicate, silent: t.reported === "SUCCEEDED" && !t.correct };
}

function grid(trials: Trial[]) {
  const out: { s: number; m: number; n: number; completed: number; incorrect: number; silent: number; abstained: number; ci: [number, number] }[] = [];
  for (const s of S_GRID)
    for (const m of M_GRID) {
      const r = trials.map((t) => replay(t, s, m));
      const completed = r.filter((x) => x.completed).length;
      const w = wilson(completed, trials.length);
      out.push({ s, m, n: trials.length, completed, incorrect: r.filter((x) => x.incorrect).length, silent: r.filter((x) => x.silent).length, abstained: r.filter((x) => x.abstained).length, ci: [w.lo ?? 0, w.hi ?? 0] });
    }
  return out;
}

/** Selection rule fixed in amendment 9: safe points only, max completion, ties -> stricter. */
export function select(g: ReturnType<typeof grid>) {
  const safe = g.filter((x) => x.incorrect === 0 && x.silent === 0);
  const best = Math.max(...safe.map((x) => x.completed));
  const tied = safe.filter((x) => x.completed === best);
  if (tied.some((x) => x.s === DEFAULT.s && x.m === DEFAULT.m)) return DEFAULT;
  tied.sort((a, b) => b.s - a.s || b.m - a.m);
  return { s: tied[0]!.s, m: tied[0]!.m };
}

function report() {
  const load = (f: string): Trial[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const dev = load(`${OUT}/dev.jsonl`);
  const hold = load(`${OUT}/holdout.jsonl`);
  const gDev = grid(dev);
  const chosen = select(gDev);
  const summary: any = { selectionRule: "amendment 9", default: DEFAULT, chosen, dev: { trials: dev.length, grid: gDev } };
  if (hold.length) {
    const gHold = grid(hold);
    const at = (p: { s: number; m: number }) => gHold.find((x) => x.s === p.s && x.m === p.m)!;
    summary.holdout = { trials: hold.length, default: at(DEFAULT), chosen: at(chosen), grid: gHold };
  }
  writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
  const row = (x: any) => `s=${x.s.toFixed(2)} m=${x.m.toFixed(3)}  completed ${x.completed}/${x.n} [${(x.ci[0] * 100).toFixed(0)},${(x.ci[1] * 100).toFixed(0)}]  incorrect ${x.incorrect}  silent ${x.silent}`;
  console.log(`dev (${dev.length} trials). chosen s=${chosen.s} m=${chosen.m}`);
  for (const m of M_GRID) console.log(`  m=${m.toFixed(3)} ` + S_GRID.map((s) => { const x = gDev.find((y) => y.s === s && y.m === m)!; return `${x.completed}${x.incorrect ? "!" + x.incorrect : ""}`.padStart(5); }).join(""));
  console.log(`  s:        ${S_GRID.map((s) => s.toFixed(2).padStart(5)).join("")}`);
  if (summary.holdout) {
    console.log(`holdout (${hold.length} trials)`);
    console.log("  default " + row(summary.holdout.default));
    console.log("  chosen  " + row(summary.holdout.chosen));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [cmd] = process.argv.slice(2);
  const split = process.argv[process.argv.indexOf("--split") + 1] ?? "dev";
  if (cmd === "collect") await collect(split);
  else report();
  process.exit(0);
}
