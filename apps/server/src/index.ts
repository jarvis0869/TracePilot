/**
 * Dashboard server: serves the static dashboard, persisted execution traces,
 * benchmark results, and runs real scenarios on demand.
 *   pnpm dashboard   ->  http://127.0.0.1:4310
 * Binds to localhost only: the live-demo endpoint launches browser sessions.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import { CONDITIONS, startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { providerFromEnv } from "@tracepilot/steel";
import { listTraces, readTrace, TRACE_DIR } from "@tracepilot/core";
import { loadProfile } from "../../../benchmarks/tracebench/metrics.js";
import { runScenario } from "./scenario.js";

try {
  process.loadEnvFile(".env");
} catch {}

const PORT = Number(process.env.DASHBOARD_PORT ?? 4310);
const STATIC: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/style.css": "style.css" };
const MIME: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8" };
const PROFILES = ["smoke", "standard", "ablation", "full", "steel-smoke"];
const DOWNLOADS = new Set(["trials.csv", "trials.jsonl", "summary.json"]);

const publicUrl = process.env.TP_FIXTURE_PUBLIC_URL;
const fixture = await startFixtureServer(publicUrl ? { host: "0.0.0.0", port: 4173 } : {});
const provider = await providerFromEnv();
let busy = false;

const app = Fastify({ logger: false });

for (const [route, file] of Object.entries(STATIC))
  app.get(route, async (_req, reply) => reply.type(MIME[file.split(".").pop()!]!).send(readFileSync(join("apps/dashboard", file))));

app.get("/api/status", async () => ({
  provider: provider.kind,
  fixture: publicUrl ?? fixture.url,
  busy,
  traces: listTraces().length,
}));

app.get("/api/scenarios", async () => ({
  tasks: TASKS.map((t) => ({ id: t.id, title: t.title, split: t.split, faults: t.faults })),
  conditions: CONDITIONS,
  presets: [
    { label: "Recover from a redesign", task: "search", condition: "redesign" },
    { label: "Refuse a decoy outside the dialog", task: "settings", condition: "decoy" },
    { label: "Abstain on identical buttons", task: "settings", condition: "duplicate" },
    { label: "Do not repeat an uncertain write", task: "deploy", condition: "ghost-submit" },
    { label: "Clean control", task: "search", condition: "clean" },
  ],
}));

app.get("/api/runs", async () =>
  listTraces().map((t) => ({
    id: t.id,
    createdAt: t.createdAt,
    scenario: t.scenario,
    provider: t.session.provider,
    sessionId: t.session.sessionId,
    outcome: t.run.outcome,
    totalMs: t.run.totalMs,
    recoveries: t.run.recoveriesUsed,
    verdict: t.groundTruth?.verdict,
  })),
);

app.get<{ Params: { id: string } }>("/api/runs/:id", async (req, reply) => readTrace(req.params.id) ?? reply.code(404).send({ error: "not found" }));

app.get<{ Params: { id: string } }>("/api/runs/:id/screenshot", async (req, reply) => {
  const t = readTrace(req.params.id);
  if (!t?.screenshot) return reply.code(404).send();
  return reply.type("image/png").send(readFileSync(join(TRACE_DIR, t.screenshot)));
});

app.post<{ Body: { task?: string; condition?: string; seed?: number } }>("/api/demo", async (req, reply) => {
  const { task, condition, seed } = req.body ?? {};
  if (!task || !condition) return reply.code(400).send({ error: "task and condition are required" });
  if (busy) return reply.code(409).send({ error: "a demo run is in progress" });
  busy = true;
  try {
    const rec = await runScenario(provider, fixture, { task, condition, ...(seed ? { seed: Number(seed) } : {}) }, publicUrl ? { baseUrl: publicUrl } : {});
    return { id: rec.id };
  } catch (e) {
    return reply.code(500).send({ error: String((e as Error).message).split("\n")[0] });
  } finally {
    busy = false;
  }
});

app.get("/api/bench", async () => {
  const out: Record<string, unknown> = {};
  for (const p of PROFILES) {
    const prof = loadProfile(`results/${p}`);
    if (prof) out[p] = prof;
  }
  return out;
});

// External validation: summary rebuilt from published trial files (benchmarks/analysis/external-summary.ts).
app.get("/api/external", async (_req, reply) => {
  try {
    return JSON.parse(readFileSync("results/external/summary.json", "utf8"));
  } catch {
    return reply.code(404).send({ error: "results/external/summary.json missing; run pnpm external:summary" });
  }
});

app.get<{ Params: { profile: string; file: string } }>("/results/:profile/:file", async (req, reply) => {
  const { profile, file } = req.params;
  if (!PROFILES.includes(profile) || !DOWNLOADS.has(file)) return reply.code(404).send();
  try {
    const body = readFileSync(join("results", profile, file));
    return reply.header("content-disposition", `attachment; filename="${profile}-${file}"`).type(file.endsWith(".csv") ? "text/csv" : "application/json").send(body);
  } catch {
    return reply.code(404).send();
  }
});

const shutdown = async () => {
  await app.close();
  await fixture.close();
  await (provider as { close?: () => Promise<void> }).close?.();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`TracePilot dashboard on http://127.0.0.1:${PORT} (provider ${provider.kind})`);
