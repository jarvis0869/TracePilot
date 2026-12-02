/**
 * Steel end-to-end check.
 *
 *   TP_PROVIDER=steel-cloud STEEL_API_KEY=... TP_FIXTURE_PUBLIC_URL=https://<tunnel> pnpm demo:steel
 *   TP_PROVIDER=steel-self-hosted STEEL_BASE_URL=http://localhost:3000 TP_FIXTURE_PUBLIC_URL=http://host.docker.internal:4173 pnpm demo:steel
 *
 * The fixture server always runs on this machine (ground truth stays local).
 * A cloud browser cannot reach your localhost: expose port 4173 with a tunnel
 * (for example `cloudflared tunnel --url http://localhost:4173`) and pass its URL.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { providerFromEnv, withSession } from "@tracepilot/steel";
import { parseWorkflow, runWorkflow } from "@tracepilot/core";

// Credentials come from the environment or a git-ignored .env file, never from arguments.
try {
  process.loadEnvFile(".env");
} catch {}

const kind = process.env.TP_PROVIDER ?? "";
if (!kind.startsWith("steel")) {
  console.error("Set TP_PROVIDER=steel-cloud or steel-self-hosted. See the header of scripts/demo-steel.ts.");
  process.exit(2);
}
const publicUrl = process.env.TP_FIXTURE_PUBLIC_URL;
if (!publicUrl) {
  console.error("Set TP_FIXTURE_PUBLIC_URL to a URL the Steel browser can reach (localhost inside a cloud browser is not your machine).");
  process.exit(2);
}

const server = await startFixtureServer({ host: "0.0.0.0", port: Number(process.env.FIXTURES_PORT ?? 4173) });
// Preflight: the remote browser must reach the fixture server through the public URL.
const health = await fetch(`${publicUrl.replace(/\/$/, "")}/healthz`).then((r) => r.ok).catch(() => false);
if (!health && kind === "steel-cloud") {
  await server.close();
  console.error(`Cannot reach ${publicUrl}/healthz from this machine. Start the tunnel first.`);
  process.exit(2);
}
// host.docker.internal often resolves only inside the container, so this is a warning for self-hosted.
if (!health) console.warn(`Warning: ${publicUrl} is not reachable from this machine. It may still be reachable from the Steel container.`);
console.log(`Fixture URL ${publicUrl}. Provider ${kind}. API key ${process.env.STEEL_API_KEY ? "set (not shown)" : "not set"}.`);
const provider = await providerFromEnv();
mkdirSync(".tracepilot/runs", { recursive: true });
let failed = 0;
try {
  for (const [taskId, fault] of [["search", "id-mutation,text-change"], ["deploy", "ghost-submit"]] as const) {
    const task = TASKS.find((t) => t.id === taskId)!;
    const runId = `steel-${Date.now()}-${taskId}`;
    const start = `${publicUrl.replace(/\/$/, "")}${task.startPath}?run=${runId}&fault=${fault}&seed=7`;
    const out = await withSession(provider, async (s) => {
      console.log(`\n${task.title} [${fault}]\n  provider=${s.provider} session=${s.sessionId} connect=${Math.round(s.connectMs)} ms`);
      if (s.viewerUrl) console.log(`  viewer: ${s.viewerUrl}`);
      const res = await runWorkflow(s.page, runId, parseWorkflow(task.actions(start)));
      return { res, session: { provider: s.provider, sessionId: s.sessionId, viewerUrl: s.viewerUrl, connectMs: Math.round(s.connectMs) } };
    });
    writeFileSync(`.tracepilot/runs/${runId}.json`, JSON.stringify({ ...out.res, session: out.session }, null, 2));
    for (const a of out.res.actions) console.log(`  ${a.actionId.padEnd(14)} ${a.outcome.padEnd(10)} ${a.reason ?? ""}`);
    const t = server.truth(runId);
    const ok = taskId === "search" ? out.res.outcome === "SUCCEEDED" && t.searches.length === 1 : out.res.outcome === "ABSTAINED" && t.deployments.length === 1;
    console.log(`  expected behaviour: ${ok ? "YES" : "NO"}   ground truth: ${JSON.stringify({ searches: t.searches.length, deployments: t.deployments.length })}`);
    if (!ok) failed++;
  }
} finally {
  await server.close();
}
process.exit(failed ? 1 : 0);
