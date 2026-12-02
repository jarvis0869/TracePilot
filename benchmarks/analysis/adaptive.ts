/**
 * Pre-registered analysis of the adaptive-recovery held-out test (amendment 11).
 * Reads results/adaptive-heldout (E1) and results/external/breakingweb-adapt (E2);
 * writes results/adaptive-decision.json. Applies rule 11f/11g exactly as written.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { wilson } from "../tracebench/metrics.js";

type T = { cond: string; strat: string; verified: boolean; incorrect: boolean; duplicate: boolean; silent: boolean; abstained: boolean; ms: number };
const load = (f: string) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const e1: T[] = load("results/adaptive-heldout/trials.jsonl").map((r) => ({ cond: r.condition, strat: r.strategy, verified: r.correct, incorrect: r.incorrect, duplicate: r.duplicate, silent: r.reported === "SUCCEEDED" && !r.correct, abstained: r.reported === "ABSTAINED", ms: r.totalMs }));
const e2: T[] = load("results/external/breakingweb-adapt/trials.jsonl").map((r) => ({ cond: r.condition, strat: r.strategy, verified: r.success, incorrect: r.decoyClicks > 0 || String(r.evaluator).includes("failed at where.symbol"), duplicate: false, silent: r.reported === "SUCCEEDED" && !r.success, abstained: r.reported === "ABSTAINED", ms: r.totalMs }));
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]! : null; };

function table(ts: T[]) {
  const strats = [...new Set(ts.map((t) => t.strat))];
  const conds = [...new Set(ts.map((t) => t.cond))].filter((c) => c !== "clean");
  const out: any = {};
  for (const s of strats) {
    const f = ts.filter((t) => t.strat === s && t.cond !== "clean");
    const w = wilson(f.filter((t) => t.verified).length, f.length);
    out[s] = {
      faulted: { k: w.k, n: w.n, lo: w.lo, hi: w.hi },
      incorrect: f.filter((t) => t.incorrect).length, duplicate: f.filter((t) => t.duplicate).length, silent: f.filter((t) => t.silent).length, abstained: f.filter((t) => t.abstained).length,
      p50: pct(f.map((t) => t.ms), 0.5), p95: pct(f.map((t) => t.ms), 0.95),
      clean: (() => { const c = ts.filter((t) => t.strat === s && t.cond === "clean"); return { k: c.filter((t) => t.verified).length, n: c.length }; })(),
      byCondition: Object.fromEntries(conds.map((c) => { const x = f.filter((t) => t.cond === c); const wc = wilson(x.filter((t) => t.verified).length, x.length); return [c, { k: wc.k, n: wc.n, lo: wc.lo, hi: wc.hi, p50: pct(x.map((t) => t.ms), 0.5), p95: pct(x.map((t) => t.ms), 0.95), incorrect: x.filter((t) => t.incorrect).length }]; })),
    };
  }
  return out;
}
const T1 = table(e1), T2 = table(e2);
function judge(c: string) {
  const reasons: string[] = [];
  const regressions: string[] = [];
  for (const [name, T] of [["E1", T1], ["E2", T2]] as const) {
    const x = T[c], d = T.D;
    if (x.incorrect || x.duplicate || x.silent) reasons.push(`${name}: safety (${x.incorrect} incorrect, ${x.duplicate} duplicate, ${x.silent} silent)`);
    for (const [cond, v] of Object.entries<any>(x.byCondition)) {
      const dv = d.byCondition[cond];
      if (v.k < dv.k) regressions.push(`${name} ${cond}: ${v.k}/${v.n} vs D ${dv.k}/${dv.n}`);
      if (v.k < dv.k - 1) reasons.push(`${name} ${cond}: ${v.k}/${v.n} < D ${dv.k}/${dv.n} - 1`);
    }
    if (x.faulted.k < d.faulted.k) reasons.push(`${name}: total ${x.faulted.k} < D ${d.faulted.k}`);
  }
  if (!(T1[c].p50 <= 0.8 * T1.D.p50)) reasons.push(`E1: P50 ${T1[c].p50} not >= 20% below D ${T1.D.p50}`);
  if (!(T2[c].p50 < T2.D.p50)) reasons.push(`E2: P50 ${T2[c].p50} not below D ${T2.D.p50}`);
  return { passes: reasons.length === 0, failedRules: reasons, regressionsVsD: regressions };
}
const decision = { "D-A1F": judge("D-A1F"), "D-A1A2": judge("D-A1A2") };
const passing = Object.entries(decision).filter(([, v]) => v.passes).map(([k]) => k);
const adopted = passing.length === 0 ? "none (keep current engine)" : passing.length === 1 ? passing[0] : "see rule 11g";
const ablations = { "D-A1": judge("D-A1"), "D-A2": judge("D-A2") };
writeFileSync("results/adaptive-decision.json", JSON.stringify({ rule: "amendment 11f/11g", adopted, decision, ablations, E1: T1, E2: T2 }, null, 2));
console.log("adopted:", adopted);
for (const [k, v] of Object.entries({ ...decision, ...ablations })) console.log(k, v.passes ? "PASSES" : "FAILS", JSON.stringify(v.failedRules), "regressions:", JSON.stringify(v.regressionsVsD));
for (const [n, T] of [["E1", T1], ["E2", T2]] as const) {
  console.log(`\n${n} faulted: strategy  verified [95% CI]  incorrect dup silent  P50 P95`);
  for (const [s, x] of Object.entries<any>(T)) console.log(`  ${s.padEnd(7)} ${x.faulted.k}/${x.faulted.n} [${Math.round(100 * x.faulted.lo)},${Math.round(100 * x.faulted.hi)}]  ${x.incorrect} ${x.duplicate} ${x.silent}  ${x.p50} ${x.p95}`);
  console.log("  per condition:", Object.keys(T.D.byCondition).map((c) => `${c}: ` + Object.entries<any>(T).map(([s, x]) => `${s}=${x.byCondition[c].k}/${x.byCondition[c].n}`).join(" ")).join("\n   "));
}
