/**
 * TraceBench runner.
 *   pnpm benchmark:smoke | benchmark:standard | benchmark:full | benchmark:ablation
 * Flags: --concurrency N  --seeds N  --out DIR
 * Env:   TP_PROVIDER, TP_FIXTURE_PUBLIC_URL (for Steel; see scripts/demo-steel.ts)
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { parseArgs } from "node:util";
import { CONDITIONS, conditionApplies, rng, startFixtureServer, TASKS, type TaskDef } from "@tracepilot/fixtures";
import { parseWorkflow } from "@tracepilot/core";
import { providerFromEnv, type BrowserProvider } from "@tracepilot/steel";
import { ABLATIONS, ADAPTIVE, CONFIRM_C1, GENERALIZATION, LEARNED, STRATEGIES, type Strategy } from "./strategies.js";
import { MemoryFingerprintStore, runWorkflow } from "@tracepilot/core";
import { groupBy, summarize, toCsv, type Trial } from "./metrics.js";


interface Profile {
  tasks: string[];
  conditions: string[];
  seeds: number;
  strategies: Record<string, Strategy>;
  /** Learn fingerprints on one clean run per task before the trials. */
  learn?: boolean;
  /** Seeds start at (seedOffset + 1) * 101, so a confirmatory run uses seeds never run before. */
  seedOffset?: number;
}

const ALL = TASKS.map((t) => t.id);
const PROFILES: Record<string, Profile> = {
  smoke: { tasks: ["search", "settings", "deploy", "records-filter", "notify-toggle"], conditions: ["redesign", "decoy", "delayed", "ghost-submit"], seeds: 2, strategies: STRATEGIES },
  standard: { tasks: ALL, conditions: ["redesign", "reorder", "delayed", "decoy", "duplicate", "ghost-submit"], seeds: 3, strategies: STRATEGIES },
  full: { tasks: ALL, conditions: ["redesign", "reorder", "delayed", "replacement", "decoy", "duplicate", "ghost-submit", "network", "nav-divergence"], seeds: 5, strategies: STRATEGIES },
  "confirm-c1": { tasks: ALL, conditions: ["redesign", "reorder", "delayed", "decoy", "duplicate", "ghost-submit"], seeds: 3, strategies: CONFIRM_C1, learn: true, seedOffset: 3 },
  // Development only: dev-split tasks, seeds 1818 and 1919.
  "adaptive-dev": { tasks: TASKS.filter((t) => t.split === "dev").map((t) => t.id), conditions: ["redesign", "reorder", "replacement", "delayed", "decoy", "duplicate", "ghost-submit"], seeds: 2, strategies: ADAPTIVE, seedOffset: 17 },
  // Development only: delayed render on dev tasks, 10 seeds 3131..4040.
  "adaptive-dev-delayed": { tasks: TASKS.filter((t) => t.split === "dev").map((t) => t.id), conditions: ["delayed"], seeds: 10, strategies: ADAPTIVE, seedOffset: 30 },
  // Held-out evaluation (amendment 11): holdout-split tasks, fresh seeds 2020, 2121, 2222.
  "adaptive-heldout": { tasks: TASKS.filter((t) => t.split === "holdout").map((t) => t.id), conditions: ["redesign", "reorder", "replacement", "delayed", "decoy", "duplicate", "ghost-submit"], seeds: 3, strategies: ADAPTIVE, seedOffset: 19 },
  "heldout-c": { tasks: ALL, conditions: ["redesign", "reorder", "delayed", "decoy", "duplicate", "ghost-submit"], seeds: 3, strategies: GENERALIZATION },
  ablation: { tasks: ALL, conditions: ["redesign", "reorder", "delayed", "decoy", "duplicate", "ghost-submit", "network"], seeds: 3, strategies: ABLATIONS },
};

try {
  process.loadEnvFile(".env");
} catch {}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { concurrency: { type: "string" }, seeds: { type: "string" }, out: { type: "string" }, "action-timeout": { type: "string" } },
});
const profileName = positionals[0] ?? "smoke";
const profile = PROFILES[profileName]!;
if (!PROFILES[profileName]) throw new Error(`Unknown profile ${profileName}. Use: ${Object.keys(PROFILES).join(", ")}`);
const seeds = Number(values.seeds ?? profile.seeds);
const concurrency = Number(values.concurrency ?? 2);
const actionTimeoutMs = Number(values["action-timeout"] ?? 5000);
const outDir = values.out ?? `results/${profileName}`;

const applies = (task: TaskDef, cond: string) => conditionApplies(task.faults, cond);

// ---- trial plan ------------------------------------------------------------
interface Planned {
  strategy: string;
  task: TaskDef;
  condition: string;
  seed: number;
}
const plan: Planned[] = [];
const notApplicable: string[] = [];
for (const taskId of profile.tasks) {
  const task = TASKS.find((t) => t.id === taskId)!;
  for (const condition of ["clean", ...profile.conditions]) {
    if (!applies(task, condition)) {
      notApplicable.push(`${taskId}/${condition}`);
      continue;
    }
    for (let s = 1; s <= seeds; s++) for (const strategy of Object.keys(profile.strategies)) plan.push({ strategy, task, condition, seed: (s + (profile.seedOffset ?? 0)) * 101 });
  }
}
// Shuffle with a fixed seed so no strategy systematically runs while the machine is busier.
const r = rng(20261202);
for (let i = plan.length - 1; i > 0; i--) {
  const j = Math.floor(r() * (i + 1));
  [plan[i], plan[j]] = [plan[j]!, plan[i]!];
}

// ---- environment record ----------------------------------------------------
const sh = (c: string) => {
  try {
    return execSync(c, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
};
const pkgVersion = (p: string) => {
  try {
    return JSON.parse(readFileSync(`node_modules/${p}/package.json`, "utf8")).version as string;
  } catch {
    return null;
  }
};

// One benchmark at a time: concurrent runs would contend for CPU and skew latency and timeouts.
mkdirSync("results", { recursive: true });
const LOCK = "results/.lock";
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, "utf8"));
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch {}
  if (alive) throw new Error(`Another TraceBench run (pid ${pid}) is active. Wait for it or remove ${LOCK}.`);
}
writeFileSync(LOCK, String(process.pid));
process.on("exit", () => rmSync(LOCK, { force: true }));

const server = await startFixtureServer({ host: process.env.TP_FIXTURE_PUBLIC_URL ? "0.0.0.0" : "127.0.0.1", port: process.env.TP_FIXTURE_PUBLIC_URL ? 4173 : 0 });
const base = (process.env.TP_FIXTURE_PUBLIC_URL ?? server.url).replace(/\/$/, "");
const providers: BrowserProvider[] = await Promise.all(Array.from({ length: concurrency }, () => providerFromEnv()));

if (profile.learn) {
  for (const taskId of profile.tasks) {
    const task = TASKS.find((t) => t.id === taskId)!;
    const store = new MemoryFingerprintStore();
    const s = await providers[0]!.acquire();
    const res = await runWorkflow(s.page, `learn-${taskId}`, parseWorkflow(task.actions(`${base}${task.startPath}?run=learn-${taskId}&fault=&seed=1`)), { store });
    await s.release();
    if (res.outcome !== "SUCCEEDED") throw new Error(`learning run failed for ${taskId}`);
    LEARNED.set(taskId, store);
  }
  console.log(`learned fingerprints for ${LEARNED.size} tasks on the clean condition`);
}
const probe = await providers[0]!.acquire();
const browserVersion = probe.context.browser()?.version() ?? null;
await probe.release();

const env = {
  profile: profileName,
  startedAt: new Date().toISOString(),
  git: (() => {
    const changed = (sh("git status --porcelain -- . ':!results'") ?? "").split("\n").filter(Boolean);
    return { commit: sh("git rev-parse HEAD"), dirty: changed.length > 0, changed };
  })(),
  node: process.version,
  packages: { playwright: pkgVersion("playwright"), "steel-sdk": pkgVersion("packages/steel/node_modules/steel-sdk") },
  browser: browserVersion,
  provider: providers[0]!.kind,
  hardware: { platform: `${os.platform()} ${os.release()}`, arch: os.arch(), cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model ?? null, memGB: Math.round(os.totalmem() / 2 ** 30) },
  config: { tasks: profile.tasks, conditions: profile.conditions, conditionFaults: CONDITIONS, seeds: Array.from({ length: seeds }, (_, i) => (i + 1 + (profile.seedOffset ?? 0)) * 101), strategies: Object.keys(profile.strategies), concurrency, actionTimeoutMs, trials: plan.length, notApplicable },
};
console.log(`TraceBench ${profileName}: ${plan.length} trials, ${Object.keys(profile.strategies).length} strategies, concurrency ${concurrency}, provider ${env.provider}, ${browserVersion}`);

// ---- execution -------------------------------------------------------------
const trials: Trial[] = [];
let next = 0;
let done = 0;
async function worker(w: number) {
  const provider = providers[w]!;
  for (;;) {
    const i = next++;
    const p = plan[i];
    if (!p) return;
    const run = `tb-${profileName}-${i}`;
    const url = `${base}${p.task.startPath}?run=${run}&fault=${CONDITIONS[p.condition]}&seed=${p.seed}`;
    const actions = parseWorkflow(p.task.actions(url)).map((a) => ({ ...a, timeoutMs: actionTimeoutMs }));
    const t0 = performance.now();
    const session = await provider.acquire();
    const sessionMs = Math.round(performance.now() - t0);
    const t1 = performance.now();
    let res;
    try {
      res = await profile.strategies[p.strategy]!(session.page, actions, p.task.id);
    } catch (e) {
      res = { reported: "FAILED" as const, indeterminate: false, recoveriesAttempted: 0, recoveriesSucceeded: 0, recoveryMs: 0, reason: `harness: ${String((e as Error).message).split("\n")[0]}` };
    } finally {
      await session.release();
    }
    const totalMs = Math.round(performance.now() - t1);
    // Let in-flight requests land before reading ground truth.
    await new Promise((r) => setTimeout(r, 150));
    const verdict = p.task.validate(server.truth(run));
    trials.push({
      trial: i,
      strategy: p.strategy,
      task: p.task.id,
      split: p.task.split,
      condition: p.condition,
      faults: CONDITIONS[p.condition]!,
      seed: p.seed,
      ...res!,
      ...verdict,
      recoveryMs: Math.round(res!.recoveryMs),
      sessionMs,
      totalMs,
      provider: session.provider,
      sessionId: session.sessionId,
      worker: w,
    });
    if (++done % 25 === 0 || done === plan.length) console.log(`  ${done}/${plan.length}`);
  }
}
await Promise.all(providers.map((_, w) => worker(w)));
await Promise.all(providers.map((p) => (p as { close?: () => Promise<void> }).close?.()));
await server.close();
trials.sort((a, b) => a.trial - b.trial);

// ---- aggregation -----------------------------------------------------------
const faulted = trials.filter((t) => t.condition !== "clean");
const by = (ts: Trial[], k: (t: Trial) => string) => Object.fromEntries([...groupBy(ts, k)].map(([g, xs]) => [g, summarize(xs)]));
const summary = {
  env: { ...env, finishedAt: new Date().toISOString() },
  overall: by(faulted, (t) => t.strategy),
  clean: by(trials.filter((t) => t.condition === "clean"), (t) => t.strategy),
  byCondition: by(faulted, (t) => `${t.strategy}|${t.condition}`),
  bySplit: by(faulted, (t) => `${t.strategy}|${t.split}`),
};
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/trials.jsonl`, trials.map((t) => JSON.stringify(t)).join("\n") + "\n");
writeFileSync(`${outDir}/trials.csv`, toCsv(trials));
writeFileSync(`${outDir}/summary.json`, JSON.stringify(summary, null, 2) + "\n");

const pct = (x: number | null) => (x === null ? "  n/a " : `${(100 * x).toFixed(1).padStart(5)}%`);
console.log(`\nFaulted trials (clean control excluded). Written to ${outDir}/`);
console.log("strategy                  n  completed  silent-fail  incorrect  duplicate  abstain   p50ms   p95ms");
for (const [s, m] of Object.entries(summary.overall))
  console.log(
    `${s.padEnd(24)} ${String(m.n).padStart(3)}  ${pct(m.verifiedCompletion.p)}     ${pct(m.silentFailure.p)}     ${pct(m.incorrectAction.p)}    ${pct(m.duplicateSideEffect.p)}  ${pct(m.abstention.p)}  ${String(m.latencyMs.p50).padStart(6)}  ${String(m.latencyMs.p95).padStart(6)}`,
  );
