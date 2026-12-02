import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { faultCtx, parseFaults, rng } from "./faults.js";
import { deployPage, interstitialPage, layout, recordsPage, resultsPage, searchPage, settingsPage, type PageCtx } from "./pages.js";

export { CONDITIONS, conditionApplies, FAULTS, rng, type Fault } from "./faults.js";
export { TASKS, type TaskDef } from "./tasks.js";

/**
 * Ground truth, recorded server-side per run id. The runtime under test never
 * reads this: it is only reachable with a token held by the evaluator.
 */
export interface RunTruth {
  searches: { q: string; scope: string }[];
  settingsSaves: { workspaceName: string; target: string; notify: string }[];
  recordQueries: { status: string }[];
  pageViews: string[];
  deployments: { id: string; service: string; env: string }[];
  decoyActions: string[];
  /** Write requests the server dropped at the network layer (never committed). */
  droppedWrites: number;
  interstitialsShown: number;
}

const emptyTruth = (): RunTruth => ({
  searches: [],
  settingsSaves: [],
  recordQueries: [],
  pageViews: [],
  deployments: [],
  decoyActions: [],
  droppedWrites: 0,
  interstitialsShown: 0,
});

/**
 * Simulate a mid-response network failure: headers sent, body truncated,
 * socket destroyed. A bare connection reset is not enough because Chrome
 * transparently retries a POST when a reused keep-alive socket is closed
 * before any response bytes arrive.
 */
function dropConnection(reply: { hijack(): void; raw: import("node:http").ServerResponse }) {
  reply.hijack();
  reply.raw.writeHead(200, { "content-type": "application/json", "content-length": "64" });
  reply.raw.write('{"ok":');
  setTimeout(() => reply.raw.destroy(), 20);
}

export interface FixtureServer {
  url: string;
  truthToken: string;
  app: FastifyInstance;
  /** Read ground truth in-process (evaluator only). */
  truth(run: string): RunTruth;
  close(): Promise<void>;
}

export async function startFixtureServer(opts: { port?: number; host?: string } = {}): Promise<FixtureServer> {
  const app = Fastify({ logger: false });
  const truthToken = randomBytes(16).toString("hex");
  const ledger = new Map<string, RunTruth>();
  const truthFor = (run: string) => {
    let t = ledger.get(run);
    if (!t) ledger.set(run, (t = emptyTruth()));
    return t;
  };
  let depSeq = 0;
  // Per-run state for one-shot faults.
  const firstWriteDropped = new Set<string>();

  const ctx = (q: Record<string, string | undefined>): PageCtx => {
    const faultParam = q.fault ?? "";
    const seed = Number(q.seed ?? 1) || 1;
    return { run: q.run ?? "anon", faultParam, seed, f: faultCtx(parseFaults(faultParam), seed) };
  };
  type Q = { Querystring: Record<string, string | undefined> };
  type B = { Body: Record<string, string | undefined> };

  app.get("/", async (_req, reply) => reply.redirect("/search"));
  app.get<Q>("/search", async (req, reply) => reply.type("text/html").send(searchPage(ctx(req.query))));
  app.get<Q>("/results", async (req, reply) => {
    const c = ctx(req.query);
    const q = req.query.q ?? "";
    const scope = req.query.scope ?? "active";
    if (c.f.has("navigation-divergence") && req.query.skipInterstitial !== "1") {
      truthFor(c.run).interstitialsShown++;
      const next = `/results?${new URLSearchParams({ ...(req.query as Record<string, string>), skipInterstitial: "1" })}`;
      return reply.type("text/html").send(interstitialPage(c, next));
    }
    truthFor(c.run).searches.push({ q, scope });
    return reply.type("text/html").send(resultsPage(c, q, scope));
  });
  app.get<Q>("/settings", async (req, reply) => reply.type("text/html").send(settingsPage(ctx(req.query))));
  app.get<Q>("/deploy", async (req, reply) => {
    const c = ctx(req.query);
    truthFor(c.run).pageViews.push("/deploy");
    return reply.type("text/html").send(deployPage(c));
  });
  app.get<Q>("/records", async (req, reply) => {
    const c = ctx(req.query);
    const r = rng(c.seed);
    const statuses = ["succeeded", "failed", "running"];
    const services = ["api-gateway", "billing-service", "auth-service", "search-indexer"];
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `dep_${1000 + i}`,
      service: services[Math.floor(r() * services.length)]!,
      env: r() < 0.5 ? "staging" : "production",
      status: statuses[Math.floor(r() * statuses.length)]!,
    }));
    const status = req.query.status ?? "";
    if (status) truthFor(c.run).recordQueries.push({ status });
    return reply.type("text/html").send(recordsPage(c, rows, status));
  });

  // ---- synthetic write endpoints -------------------------------------
  const faultsOf = (req: { headers: Record<string, unknown> }) => {
    const ref = String(req.headers.referer ?? "");
    try {
      const u = new URL(ref);
      return parseFaults(u.searchParams.get("fault") ?? "");
    } catch {
      return parseFaults("");
    }
  };

  app.post<B>("/api/settings", async (req, reply) => {
    const run = req.body.run ?? "anon";
    const faults = faultsOf(req);
    if (faults.has("network-interruption") && !firstWriteDropped.has(`settings:${run}`)) {
      firstWriteDropped.add(`settings:${run}`);
      truthFor(run).droppedWrites++;
      dropConnection(reply);
      return reply;
    }
    truthFor(run).settingsSaves.push({ workspaceName: req.body.workspaceName ?? "", target: req.body.target ?? "", notify: req.body.notify ?? "" });
    return { ok: true };
  });

  app.post<B>("/api/deployments", async (req, reply) => {
    const run = req.body.run ?? "anon";
    const faults = faultsOf(req);
    if (faults.has("network-interruption") && !firstWriteDropped.has(`deploy:${run}`)) {
      firstWriteDropped.add(`deploy:${run}`);
      truthFor(run).droppedWrites++;
      dropConnection(reply);
      return reply;
    }
    const id = `dep_${2000 + ++depSeq}`;
    truthFor(run).deployments.push({ id, service: req.body.service ?? "", env: req.body.env ?? "" });
    if (faults.has("ghost-submit")) {
      // Committed server-side, but the client sees a gateway error.
      return reply.code(502).send({ error: "bad gateway" });
    }
    return { ok: true, id };
  });

  app.post<B>("/api/decoy", async (req) => {
    truthFor(req.body.run ?? "anon").decoyActions.push(req.body.name ?? "?");
    return { ok: true };
  });

  // ---- evaluator-only ground truth -----------------------------------
  app.get<{ Params: { run: string } }>("/__truth/:run", async (req, reply) => {
    if (req.headers["x-truth-token"] !== truthToken) return reply.code(404).send();
    return truthFor(req.params.run);
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).type("text/html").send(layout(ctx({}), "Not found", "<h1>Not found</h1>")),
  );

  const host = opts.host ?? "127.0.0.1";
  const address = await app.listen({ port: opts.port ?? 0, host });
  return {
    url: address,
    truthToken,
    app,
    truth: (run) => structuredClone(truthFor(run)),
    close: () => app.close(),
  };
}
