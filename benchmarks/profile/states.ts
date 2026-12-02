/**
 * Latency profile: time spent in each engine state, on DEV-split TraceBench
 * tasks only (never held-out or confirmatory data). Seeds 1818 and 1919.
 *   tsx benchmarks/profile/states.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { CONDITIONS, conditionApplies, startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { parseWorkflow, runWorkflow, type ActionResult } from "@tracepilot/core";

const CONDS = ["clean", "redesign", "reorder", "replacement", "decoy", "delayed"];
const SEEDS = [1818, 1919];
const server = await startFixtureServer({ host: "127.0.0.1", port: 0 });
const base = server.url.replace(/\/$/, "");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const perState: Record<string, number[]> = {};
const perAction: { cond: string; recovered: boolean; ms: number; resolveMs: number; recoveryMs: number; discoverMs: number; rankMs: number; candidates: number }[] = [];
let i = 0;
for (const t of TASKS.filter((x) => x.split === "dev"))
  for (const c of CONDS) {
    if (!conditionApplies(t.faults, c)) continue;
    for (const seed of SEEDS) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const run = `prof-${i++}`;
      const res = await runWorkflow(page, run, parseWorkflow(t.actions(`${base}${t.startPath}?run=${run}&fault=${c === "clean" ? "" : CONDITIONS[c]}&seed=${seed}`)), {});
      await ctx.close();
      for (const a of res.actions as ActionResult[]) {
        const tr = a.transitions;
        for (let k = 0; k < tr.length; k++) {
          const next = tr[k + 1]?.atMs ?? a.timings.totalMs;
          (perState[tr[k]!.to] ??= []).push(next - tr[k]!.atMs);
        }
        const rec = a.recovery.find((r) => r.ranking);
        perAction.push({ cond: c, recovered: a.recovered, ms: a.timings.totalMs, resolveMs: a.timings.resolveMs, recoveryMs: a.timings.recoveryMs, discoverMs: rec?.timings.discoverMs ?? 0, rankMs: rec?.timings.rankMs ?? 0, candidates: rec?.ranking?.considered ?? 0 });
      }
    }
  }
await browser.close();
await server.close();
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!) : 0; };
const states = Object.entries(perState).map(([s, xs]) => ({ state: s, n: xs.length, totalMs: Math.round(xs.reduce((a, b) => a + b, 0)), p50: q(xs, 0.5), p95: q(xs, 0.95) })).sort((a, b) => b.totalMs - a.totalMs);
const rec = perAction.filter((a) => a.recovered);
const summary = {
  scope: "dev split only, seeds 1818/1919",
  actions: perAction.length,
  states,
  recoveredActions: { n: rec.length, p50Total: q(rec.map((a) => a.ms), 0.5), p95Total: q(rec.map((a) => a.ms), 0.95), p50Resolve: q(rec.map((a) => a.resolveMs), 0.5), p50Discover: q(rec.map((a) => a.discoverMs), 0.5), p50Rank: q(rec.map((a) => a.rankMs), 0.5), p50Candidates: q(rec.map((a) => a.candidates), 0.5) },
  plainActions: { n: perAction.length - rec.length, p50Total: q(perAction.filter((a) => !a.recovered).map((a) => a.ms), 0.5) },
};
mkdirSync("results/profile", { recursive: true });
writeFileSync("results/profile/states.json", JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
