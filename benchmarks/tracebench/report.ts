/**
 * Build results/REPORT.md from results/<profile>/summary.json.
 * Every number in the report comes from those files.
 */
import { writeFileSync } from "node:fs";
import { loadProfile, type Profile, type Rate, type Summary } from "./metrics.js";


const load = (p: string) => loadProfile(`results/${p}`);
type File = Profile;
const pct = (r: Rate) => (r.p === null ? "n/a" : `${(100 * r.p).toFixed(1)}% [${(100 * r.lo!).toFixed(0)}, ${(100 * r.hi!).toFixed(0)}]`);
const frac = (r: Rate) => `${r.k}/${r.n}`;
const ms = (x: number | null) => (x === null ? "n/a" : String(x));

function mainTable(rows: Record<string, Summary>): string {
  const h = "| Strategy | Trials | Confirmed completion | Verified completion | Silent failure | Incorrect action | Duplicate side effect | Abstained | p50 ms | p95 ms | p99 ms |\n|---|---|---|---|---|---|---|---|---|---|---|";
  return [h, ...Object.entries(rows).sort().map(([s, m]) => `| ${s} | ${m.n} | ${pct(m.confirmedCompletion)} | ${pct(m.verifiedCompletion)} | ${pct(m.silentFailure)} | ${frac(m.incorrectAction)} | ${frac(m.duplicateSideEffect)} | ${pct(m.abstention)} | ${ms(m.latencyMs.p50)} | ${ms(m.latencyMs.p95)} | ${ms(m.latencyMs.p99)} |`)].join("\n");
}

function conditionTable(f: File): string {
  const strategies = Object.keys(f.overall).sort();
  const conds = [...new Set(Object.keys(f.byCondition).map((k) => k.split("|")[1]!))].sort();
  const h = `| Condition | ${strategies.map((s) => `${s} confirmed / abstained / incorrect / dup`).join(" | ")} |\n|---|${strategies.map(() => "---").join("|")}|`;
  return [
    h,
    ...conds.map((c) => `| ${c} | ${strategies.map((s) => { const m = f.byCondition[`${s}|${c}`]; return m ? `${frac(m.confirmedCompletion)} / ${m.abstention.k} / ${m.incorrectAction.k} / ${m.duplicateSideEffect.k}` : "n/a"; }).join(" | ")} |`),
  ].join("\n");
}

function splitTable(f: File): string {
  const strategies = Object.keys(f.overall).sort();
  const cell = (k: string) => (f.bySplit[k] ? `${pct(f.bySplit[k]!.confirmedCompletion)} (n=${f.bySplit[k]!.n})` : "n/a");
  return ["| Strategy | Dev confirmed completion | Held-out confirmed completion |", "|---|---|---|", ...strategies.map((s) => `| ${s} | ${cell(`${s}|dev`)} | ${cell(`${s}|holdout`)} |`)].join("\n");
}

function recoveryLine(f: File, s: string): string {
  const m = f.overall[s];
  if (!m || m.recoverySuccess.n === 0) return "";
  return `${s}: ${m.recoverySuccess.k}/${m.recoverySuccess.n} recovery actions verified by postconditions; false recovery (a reported-successful recovery in a trial with an incorrect action, a duplicate, or an unconfirmed success) ${frac(m.falseRecovery)}; mean recovery time per trial with recovery ${m.recoveryMsMean} ms.`;
}

/** Why TracePilot's percentage differs between profiles: same metric, different denominators. */
function reconciliation(profiles: [string, File | null][]): string {
  const rows = profiles.filter((p): p is [string, File] => !!p[1]).map(([name, f]) => {
    const k = f.overall["D-tracepilot"] ? "D-tracepilot" : "D-full";
    const m = f.overall[k]!;
    const gap = f.trials.filter((t) => t.strategy === k && t.condition !== "clean" && t.correct && !t.incorrect && !t.duplicate && t.reported !== "SUCCEEDED");
    const by = new Map<string, number>();
    for (const t of gap) by.set(t.condition, (by.get(t.condition) ?? 0) + 1);
    return `| ${name} | ${k} | ${f.env.config.conditions.join(", ")} | ${m.n} | ${frac(m.confirmedCompletion)} = ${pct(m.confirmedCompletion)} | ${frac(m.verifiedCompletion)} = ${pct(m.verifiedCompletion)} | ${[...by].map(([c, n]) => `${n} ${c}`).join(", ") || "none"} |`;
  });
  return ["| Profile | Strategy | Fault conditions | Faulted trials | Confirmed | Verified | Verified but not claimed |", "|---|---|---|---|---|---|---|", ...rows].join("\n");
}

function delta(f: File, a: string, b: string): string {
  const x = f.overall[a]?.confirmedCompletion;
  const y = f.overall[b]?.confirmedCompletion;
  if (!x?.p || y?.p === null || y?.p === undefined) return "n/a";
  const pp = 100 * (x.p - y.p);
  const rel = y.p > 0 ? `${((100 * (x.p - y.p)) / y.p).toFixed(0)}% relative` : "relative change undefined (baseline 0%)";
  return `${pp >= 0 ? "+" : ""}${pp.toFixed(1)} percentage points (${rel})`;
}

function envBlock(f: File): string {
  const e = f.env;
  return `Commit \`${e.git.commit?.slice(0, 10)}\`${e.git.dirty ? ` (dirty: ${(e.git.changed ?? ["unknown"]).join(", ")})` : " (clean tree)"}; provider \`${e.provider}\`; browser ${e.browser}; Node ${e.node}; Playwright ${e.packages.playwright}; ${e.hardware.cpus} CPU, ${e.hardware.memGB} GB; concurrency ${e.config.concurrency}; action budget ${e.config.actionTimeoutMs} ms; seeds ${e.config.seeds.join(", ")}; ${e.config.trials} trials; ${e.startedAt} to ${e.finishedAt}.`;
}

const smoke = load("smoke");
const standard = load("standard");
const ablation = load("ablation");
const main = standard ?? smoke;
const parts: string[] = [];

parts.push(`# TraceBench evaluation report

Generated by \`pnpm benchmark:report\` from \`results/*/summary.json\`. Raw trials are in \`results/*/trials.jsonl\` and \`trials.csv\`.

These are results on the synthetic TraceBench fixture site with injected faults. They are not official results for MiniWoB++, BrowserGym, WebArena or any leaderboard.

## Hypothesis

Engineering hypothesis (not a finding): explicit postconditions, deterministic semantic recovery with abstention, and a side-effect-aware retry policy increase verified task completion under website changes, without incorrect actions or duplicate side effects, at a bounded latency cost.

## Method

- Each trial: new isolated browser context, one task, one fault condition, one seed.
- All strategies get the same action contracts, the same per-action time budget, and the same postcondition assertions.
- A: recorded CSS selectors. B: \`getByRole\`/\`getByLabel\` scoped to the element's landmark, dialog or group, Playwright auto-waiting, web-first assertions. D: TracePilot.
- Ground truth comes from the fixture server's ledger (requests that reached the "application"). The runtime cannot read it.
- Verified completion: ground truth shows the intended effect happened exactly once, and nothing unintended happened. This is true even when the strategy reported failure or abstained (for example, the server committed a write but the client showed an error).
- Confirmed completion: the strategy reported success and ground truth agrees. This is the primary metric.
- Silent failure: the strategy reported success, but ground truth disagrees.
- Intervals are Wilson 95% intervals. Clean (no-fault) trials are reported separately and are excluded from the fault tables.
- Dev tasks were used to develop and tune the algorithm. Held-out tasks were written after tuning and were not used to change thresholds.`);

if (main) {
  parts.push(`## Main results (${main.env.profile} profile)

${envBlock(main)}

### Faulted trials

${mainTable(main.overall)}

D versus B (confirmed completion): ${delta(main, "D-tracepilot", "B-strong")}.
D versus A (confirmed completion): ${delta(main, "D-tracepilot", "A-css")}.

${recoveryLine(main, "D-tracepilot")}

### Clean control

${mainTable(main.clean)}

### By fault condition

${conditionTable(main)}

### Development versus held-out tasks

${splitTable(main)}

Condition/task pairs that do not apply (the page cannot express the fault): ${main.env.config.notApplicable.join(", ") || "none"}.`);
}

parts.push(`## Reconciling the percentages

TracePilot's completion rate differs between profiles because each profile has a different task and fault grid, so the denominators differ. Verified exceeds confirmed when the server committed a write but the runtime correctly declined to claim success.

${reconciliation([["smoke", smoke], ["standard", standard], ["ablation", ablation]])}`);

if (smoke && standard) parts.push(`## Smoke profile (CI-sized)\n\n${envBlock(smoke)}\n\n${mainTable(smoke.overall)}`);

if (ablation) {
  parts.push(`## Ablation (${ablation.env.profile} grid)

${envBlock(ablation)}

Unsafe variants (no side-effect policy, no postconditions) ran only against the synthetic fixture site.

${mainTable(ablation.overall)}

### Ablation by condition

${conditionTable(ablation)}`);
}

parts.push(`## Threats to validity

- One synthetic application, written by the same authors as the runtime. Fault types and tasks may favour the recovery algorithm.
- Small number of distinct tasks; several held-out tasks are parameter variants of dev tasks.
- Baseline B uses the target descriptions written for TracePilot. A different engineer could write different locators.
- Similarity scores are heuristics. Thresholds were set on dev tasks. They are not calibrated probabilities.
- Results come from local Chromium unless the provider field says otherwise.

## Reproduce

\`\`\`
pnpm install
pnpm benchmark:smoke      # or benchmark:standard, benchmark:ablation, benchmark:full
pnpm benchmark:report
\`\`\`
`);

writeFileSync("results/REPORT.md", parts.join("\n\n") + "\n");
console.log("Wrote results/REPORT.md");
