/**
 * Local demonstration: real Chrome, real fixture site, real faults.
 *   pnpm demo            (headless)
 *   HEADED=1 pnpm demo   (watch the browser)
 */
import { startFixtureServer } from "@tracepilot/fixtures";
import { LocalProvider } from "@tracepilot/steel";
import { runScenario } from "@tracepilot/server";
import type { ActionResult } from "@tracepilot/core";

const server = await startFixtureServer();
const provider = new LocalProvider({ headless: process.env.HEADED !== "1" });

const scenes = [
  { task: "search", condition: "clean", title: "1. Clean run" },
  { task: "search", condition: "redesign", title: "2. Site redesign: ids mutated, 'Search' renamed 'Find'" },
  { task: "settings", condition: "decoy", title: "3. Misleading decoy outside the dialog" },
  { task: "deploy", condition: "ghost-submit", title: "4. Server commits, client shows an error" },
];

const pad = (s: unknown, n: number) => String(s).padEnd(n).slice(0, n);

function explain(a: ActionResult) {
  for (const rec of a.recovery) {
    console.log(`     failure: ${rec.failure.cls} (${rec.failure.dispatch}) - ${rec.failure.message}`);
    console.log(`     policy:  ${rec.policy.reason}`);
    const rk = rec.ranking;
    if (!rk) continue;
    console.log(`     ranked ${rk.top.length} of ${rk.considered} candidates (min score ${rk.minScore}, min margin ${rk.minMargin}); rejected ${rk.rejected.length}`);
    for (const c of rk.top.slice(0, 3))
      console.log(`       #${c.rank} ${c.score.toFixed(3)} ${pad(c.summary, 44)} ${c.contributions.map((x) => `${x.feature} ${x.contribution.toFixed(2)}`).join(" | ")}`);
    for (const r of rk.rejected.filter((r) => r.reason.startsWith("outside")).slice(0, 2)) console.log(`       rejected ${r.summary}: ${r.reason}`);
  }
}

for (const sc of scenes) {
  const t = await runScenario(provider, server, { task: sc.task, condition: sc.condition });
  console.log(`\n${sc.title}\n   task: ${t.scenario.title}   faults: ${t.scenario.faults || "none"}`);
  for (const a of t.run.actions) {
    console.log(`   ${pad(a.actionId, 14)} ${pad(a.outcome, 10)} ${pad(a.timings.totalMs + " ms", 8)} executed=${a.executed} verified=${a.verified}${a.indeterminate ? " INDETERMINATE" : ""}${a.reason ? `  ${a.reason}` : ""}`);
    if (a.recovery.length) explain(a);
  }
  const g = t.groundTruth!;
  console.log(`   run: ${t.run.outcome} in ${t.run.totalMs} ms   ground truth: ${JSON.stringify(g.verdict)}`);
}
console.log(`\nTraces written to .tracepilot/runs/. Open them with pnpm dashboard.`);
await provider.close();
await server.close();
