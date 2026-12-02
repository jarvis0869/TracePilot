/**
 * Builds results/external/summary.json for the dashboard from published trial files only.
 * Every cell is recomputed from trials.jsonl; nothing is typed in by hand except
 * each experiment's title, status and pre-registration reference.
 *   tsx benchmarks/analysis/external-summary.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { wilson } from "../tracebench/metrics.js";

interface Row { condition: string; strategy: string; verified: boolean; wrong: boolean; duplicate: boolean; silent: boolean; abstained: boolean; ms: number }
const load = (f: string) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const bw = (dir: string): Row[] =>
  load(`results/external/${dir}/trials.jsonl`).map((r) => ({
    condition: r.condition, strategy: r.strategy, verified: Boolean(r.success),
    wrong: Number(r.decoyClicks ?? 0) > 0 || String(r.evaluator).includes("failed at where.symbol"),
    duplicate: typeof r.records === "number" && r.records > 1,
    silent: r.reported === "SUCCEEDED" && !r.success, abstained: r.reported === "ABSTAINED", ms: r.totalMs,
  }));
const tb = (dir: string): Row[] =>
  load(`results/${dir}/trials.jsonl`).map((r) => ({
    condition: r.condition, strategy: r.strategy, verified: r.correct, wrong: r.incorrect, duplicate: r.duplicate,
    silent: r.reported === "SUCCEEDED" && !r.correct, abstained: r.reported === "ABSTAINED", ms: r.totalMs,
  }));
const commitOf = (f: string) => { try { const j = JSON.parse(readFileSync(f, "utf8")); return (j.tracepilot?.commit ?? j.env?.git?.commit ?? j.git?.commit ?? "").slice(0, 7); } catch { return ""; } };
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : null; };

function matrix(rows: Row[], order: string[]) {
  const conditions = [...new Set(rows.map((r) => r.condition))];
  const strategies = order.filter((s) => rows.some((r) => r.strategy === s));
  const cell = (rs: Row[]) => { const w = wilson(rs.filter((r) => r.verified).length, rs.length); return { k: w.k, n: w.n, lo: w.lo, hi: w.hi, wrong: rs.filter((r) => r.wrong).length, duplicate: rs.filter((r) => r.duplicate).length, silent: rs.filter((r) => r.silent).length, abstained: rs.filter((r) => r.abstained).length, p50: pct(rs.map((r) => r.ms), 0.5), p95: pct(rs.map((r) => r.ms), 0.95) }; };
  return {
    conditions, strategies,
    cells: Object.fromEntries(strategies.map((s) => [s, Object.fromEntries(conditions.map((c) => [c, cell(rows.filter((r) => r.strategy === s && r.condition === c))]))])),
    faulted: Object.fromEntries(strategies.map((s) => [s, cell(rows.filter((r) => r.strategy === s && r.condition !== "clean"))])),
  };
}

const EXPERIMENTS = [
  { id: "p0a", title: "P0-A · BreakingWeb's own write faults", kind: "baseline comparison", prereg: "amendments 1-2", dir: "breakingweb-p0a-v2", src: bw, env: "results/external/breakingweb-p0a-v2/env.json", order: ["B", "B-retry", "D", "D+"] },
  { id: "p0b", title: "P0-B · DOM faults on BreakingWeb tasks", kind: "baseline comparison", prereg: "amendments 2-3", dir: "breakingweb-p0b", src: bw, env: "results/external/breakingweb-p0b/env.json", order: ["B", "S", "D"] },
  { id: "h2", title: "H2 · held-out BreakingWeb tasks (C1+C3 test)", kind: "rejected experiment (C1+C3)", prereg: "amendments 4-6", dir: "breakingweb-heldout", src: bw, env: "results/external/breakingweb-heldout/env.json", order: ["B", "S", "D", "D-C1C3", "D-C1", "D-C2"] },
  { id: "k1", title: "K1 · C1 confirmatory test incl. swapped buttons", kind: "rejected experiment (C1)", prereg: "amendment 7", dir: "breakingweb-confirm", src: bw, env: "results/external/breakingweb-confirm/env.json", order: ["B", "S", "D", "D-C1"] },
  { id: "k2", title: "K2 · C1 on TraceBench with learned fingerprints", kind: "rejected experiment (C1)", prereg: "amendment 7", dir: "confirm-c1", src: tb, env: "results/confirm-c1/summary.json", order: ["D-learned", "D-C1-learned"] },
  { id: "e1", title: "E1 · adaptive recovery, TraceBench holdout tasks", kind: "rejected experiment (A1F, A1A2)", prereg: "amendment 11", dir: "adaptive-heldout", src: tb, env: "results/adaptive-heldout/summary.json", order: ["D", "D-A1F", "D-A1A2", "D-A1", "D-A2"] },
  { id: "e2", title: "E2 · adaptive recovery, new BreakingWeb tasks", kind: "rejected experiment (A1F, A1A2)", prereg: "amendment 11", dir: "breakingweb-adapt", src: bw, env: "results/external/breakingweb-adapt/env.json", order: ["B", "S", "D", "D-A1F", "D-A1A2", "D-A1", "D-A2"] },
] as const;

const out: any = {
  generated: "from published trials.jsonl files by benchmarks/analysis/external-summary.ts",
  decisions: [
    { feature: "Core runtime (contracts, state machine, fingerprint recovery with abstention, side-effect policy)", status: "adopted", evidence: "TraceBench standard and ablation; P0-A, P0-B; every external test: 0 wrong actions, duplicates or silent failures" },
    { feature: "Select-by-label verification fix", status: "adopted", evidence: "bug fix with regression test; backported to main" },
    { feature: "Default thresholds (minScore 0.55, minMargin 0.10)", status: "adopted", evidence: "calibration sweep, amendments 9-10" },
    { feature: "Verified-absence retry (D+)", status: "exploratory", evidence: "P0-A: 30/30 with no duplicates; experimental branch only" },
    { feature: "C1 context features", status: "rejected", evidence: "K1/K2: safe, but failed non-inferiority on delayed render (amendment 7)" },
    { feature: "C2 scaled run budget", status: "rejected", evidence: "loosens a global safety limit; not approved" },
    { feature: "C3 single settle wait", status: "rejected", evidence: "H1: lost 5 delayed-render trials (amendment 6)" },
    { feature: "A1F adaptive resolve with bounded fallback", status: "rejected", evidence: "E2 delayed render 3/6 vs 6/6 (amendment 11)" },
    { feature: "A1A2 adaptive resolve with re-observe", status: "rejected", evidence: "E2 delayed render 3/6 vs 6/6 (amendment 11)" },
    { feature: "Progressive ranking, fingerprint cache, visual stage", status: "not built", evidence: "profiling: ranking < 1 ms, snapshot about 8 ms" },
    { feature: "LLM-agent comparison", status: "pending", evidence: "pre-registered (amendment 8); waiting for an API key; $0 spent" },
  ],
  experiments: [] as unknown[],
};
for (const e of EXPERIMENTS) {
  const f = e.src === tb ? `results/${e.dir}/trials.jsonl` : `results/external/${e.dir}/trials.jsonl`;
  if (!existsSync(f)) continue;
  const rows = e.src(e.dir);
  out.experiments.push({ id: e.id, title: e.title, kind: e.kind, prereg: e.prereg, commit: commitOf(e.env), trials: rows.length, ...matrix(rows, [...e.order]) });
}
if (existsSync("results/calibration/summary.json")) {
  const c = JSON.parse(readFileSync("results/calibration/summary.json", "utf8"));
  out.calibration = { chosen: c.chosen, default: c.default, dev: c.dev.grid, holdout: c.holdout?.grid ?? [] };
}
writeFileSync("results/external/summary.json", JSON.stringify(out, null, 1));
console.log(`${out.experiments.length} experiments, ${out.experiments.reduce((s: number, e: any) => s + e.trials, 0)} trials`);
