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
import { startFixtureServer } from "@tracepilot/fixtures";
import { providerFromEnv } from "@tracepilot/steel";
import { runScenario } from "@tracepilot/server";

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
let failed = 0;
try {
  for (const [task, condition, expect] of [["search", "redesign", "SUCCEEDED"], ["deploy", "ghost-submit", "ABSTAINED"]] as const) {
    const t = await runScenario(provider, server, { task, condition }, { baseUrl: publicUrl });
    console.log(`\n${t.scenario.title} [${t.scenario.faults}]\n  provider=${t.session.provider} session=${t.session.sessionId} connect=${t.session.connectMs} ms`);
    if (t.session.viewerUrl) console.log(`  viewer: ${t.session.viewerUrl}`);
    for (const a of t.run.actions) console.log(`  ${a.actionId.padEnd(14)} ${a.outcome.padEnd(10)} ${a.reason ?? ""}`);
    // search: must recover and complete. deploy/ghost-submit: must abstain and leave exactly one deployment.
    const ok = t.run.outcome === expect && !t.groundTruth!.verdict.duplicate && !t.groundTruth!.verdict.incorrect && (expect === "ABSTAINED" || t.groundTruth!.verdict.correct);
    console.log(`  expected behaviour: ${ok ? "YES" : "NO"}   trace: .tracepilot/runs/${t.id}.json`);
    if (!ok) failed++;
  }
} finally {
  await server.close();
}
process.exit(failed ? 1 : 0);
