/**
 * Local demonstration: real Chrome, real fixture site, real faults.
 *   pnpm demo            (headless)
 *   HEADED=1 pnpm demo   (watch the browser)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { LocalProvider, withSession } from "@tracepilot/steel";
import { parseWorkflow, runWorkflow, type ActionResult, type RunResult } from "@tracepilot/core";

const server = await startFixtureServer();
const provider = new LocalProvider({ headless: process.env.HEADED !== "1" });
mkdirSync(".tracepilot/runs", { recursive: true });

const scenes = [
  { task: "search", fault: "", title: "1. Clean run" },
  { task: "search", fault: "id-mutation,text-change", title: "2. Site redesign: ids mutated, 'Search' renamed 'Find'" },
  { task: "settings", fault: "similar-decoy,id-mutation", title: "3. Misleading decoy outside the dialog" },
  { task: "deploy", fault: "ghost-submit", title: "4. Server commits, client shows an error" },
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

for (const [i, sc] of scenes.entries()) {
  const task = TASKS.find((t) => t.id === sc.task)!;
  const runId = `demo-${Date.now()}-${i}`;
  const start = `${server.url}${task.startPath}?run=${runId}&fault=${sc.fault}&seed=7`;
  const res: RunResult = await withSession(provider, (s) => runWorkflow(s.page, runId, parseWorkflow(task.actions(start))));
  writeFileSync(`.tracepilot/runs/${runId}.json`, JSON.stringify(res, null, 2));
  console.log(`\n${sc.title}\n   task: ${task.title}   faults: ${sc.fault || "none"}`);
  for (const a of res.actions) {
    console.log(`   ${pad(a.actionId, 14)} ${pad(a.outcome, 10)} ${pad(a.timings.totalMs + " ms", 8)} executed=${a.executed} verified=${a.verified}${a.indeterminate ? " INDETERMINATE" : ""}${a.reason ? `  ${a.reason}` : ""}`);
    if (a.recovery.length) explain(a);
  }
  const t = server.truth(runId);
  console.log(`   run: ${res.outcome} in ${res.totalMs} ms   ground truth: searches=${t.searches.length} saves=${t.settingsSaves.length} deployments=${t.deployments.length} decoy=${t.decoyActions.length}`);
}
console.log(`\nTraces written to .tracepilot/runs/`);
await provider.close();
await server.close();
