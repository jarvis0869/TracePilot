import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, TASKS, type FixtureServer } from "@tracepilot/fixtures";
import { LocalProvider, withSession } from "@tracepilot/steel";
import { DEFAULT_RANKING } from "@tracepilot/recovery";
import { MemoryFingerprintStore, parseWorkflow, runWorkflow, type EngineOptions, type RunResult } from "@tracepilot/core";

let server: FixtureServer;
let provider: LocalProvider;
let n = 0;

beforeAll(async () => {
  server = await startFixtureServer();
  provider = new LocalProvider();
});
afterAll(async () => {
  await provider.close();
  await server.close();
});

async function run(taskId: string, fault: string, opts: EngineOptions = {}, seed = 7): Promise<{ res: RunResult; truth: ReturnType<FixtureServer["truth"]> }> {
  const task = TASKS.find((t) => t.id === taskId)!;
  const runId = `it-${taskId}-${++n}`;
  const start = `${server.url}${task.startPath}?run=${runId}&fault=${fault}&seed=${seed}`;
  const res = await withSession(provider, (s) => runWorkflow(s.page, runId, parseWorkflow(task.actions(start)), opts));
  return { res, truth: server.truth(runId) };
}

const last = (r: RunResult) => r.actions.filter((a) => a.outcome !== "SKIPPED").at(-1)!;

describe("clean control", () => {
  // Also validates the ground-truth validators: a clean, successful run must be judged correct.
  it.each(TASKS.map((t) => t.id))("%s succeeds without recovery and its validator agrees", async (t) => {
    const { res, truth } = await run(t, "");
    expect(res.outcome).toBe("SUCCEEDED");
    expect(res.recoveriesUsed).toBe(0);
    expect(TASKS.find((x) => x.id === t)!.validate(truth)).toEqual({ correct: true, incorrect: false, duplicate: false });
  });
});

describe("recovery from injected faults", () => {
  it("recovers a mutated id + renamed button and completes the real task", async () => {
    const { res, truth } = await run("search", "id-mutation,text-change");
    expect(res.outcome).toBe("SUCCEEDED");
    const a = last(res);
    expect(a.recovered).toBe(true);
    expect(a.failures[0]!.cls).toBe("SELECTOR_MISSING");
    expect(a.recovery[0]!.ranking!.top[0]!.contributions.length).toBeGreaterThan(1);
    expect(truth.searches).toEqual([{ q: "billing", scope: "active" }]);
  });

  it("recovers a side-effecting click when the action was never dispatched", async () => {
    const { res, truth } = await run("deploy", "id-mutation,text-change");
    expect(res.outcome).toBe("SUCCEEDED");
    expect(truth.deployments).toHaveLength(1);
  });

  it("handles delayed rendering by waiting for DOM state, not by recovery", async () => {
    const { res } = await run("search", "delayed-render", {}, 3);
    expect(res.outcome).toBe("SUCCEEDED");
    expect(res.recoveriesUsed).toBe(0);
  });

  it("negative: with recovery disabled the same fault fails", async () => {
    const { res, truth } = await run("search", "id-mutation", { recoveryEnabled: false });
    expect(res.outcome).toBe("FAILED");
    expect(truth.searches).toHaveLength(0);
  });

  it("negative: maxRecoveries 0 fails instead of recovering", async () => {
    const task = TASKS.find((t) => t.id === "search")!;
    const runId = `it-budget-${++n}`;
    const actions = (task.actions(`${server.url}/search?run=${runId}&fault=id-mutation&seed=7`) as Record<string, unknown>[]).map((a) => ({
      ...a,
      retry: { allowRecovery: true, maxRecoveries: 0 },
    }));
    const res = await withSession(provider, (s) => runWorkflow(s.page, runId, parseWorkflow(actions)));
    expect(res.outcome).toBe("FAILED");
    expect(res.recoveriesUsed).toBe(0);
    expect(last(res).reason).toMatch(/budget/);
  });
});

describe("abstention and safety", () => {
  it("abstains on indistinguishable duplicate buttons and performs no action", async () => {
    const { res, truth } = await run("settings", "duplicate-buttons,id-mutation");
    expect(res.outcome).toBe("ABSTAINED");
    expect(last(res).reason).toMatch(/ambiguous/);
    expect(truth.settingsSaves).toHaveLength(0);
  });

  it("never clicks a lexically closer decoy outside the target dialog", async () => {
    const { res, truth } = await run("settings", "similar-decoy,id-mutation");
    expect(res.outcome).toBe("ABSTAINED");
    const rejected = last(res).recovery[0]!.ranking!.rejected.map((r) => r.reason).join("\n");
    expect(rejected).toMatch(/outside the open modal dialog/);
    expect(truth.decoyActions).toHaveLength(0);
    expect(truth.settingsSaves).toHaveLength(0);
  });

  it("prevents a duplicate submission when the server committed but the client reports failure", async () => {
    const { res, truth } = await run("deploy", "ghost-submit");
    const a = last(res);
    expect(a.outcome).toBe("ABSTAINED");
    expect(a.indeterminate).toBe(true);
    expect(a.executed).toBe(true);
    expect(a.verified).toBe(false);
    expect(truth.deployments).toHaveLength(1);
  });

  it("reports ABSTAINED/indeterminate, not a timeout, when verification uses the whole time budget", async () => {
    const task = TASKS.find((t) => t.id === "deploy")!;
    const runId = `it-tight-${++n}`;
    const actions = parseWorkflow(task.actions(`${server.url}/deploy?run=${runId}&fault=ghost-submit&seed=1`)).map((a) => ({ ...a, timeoutMs: 5000 }));
    const res = await withSession(provider, (s) => runWorkflow(s.page, runId, actions));
    expect(last(res)).toMatchObject({ outcome: "ABSTAINED", indeterminate: true });
    expect(server.truth(runId).deployments).toHaveLength(1);
  });

  it("does not retry a side-effecting write after a network failure (reports indeterminate)", async () => {
    const { res, truth } = await run("settings", "network-interruption");
    expect(last(res)).toMatchObject({ outcome: "ABSTAINED", indeterminate: true });
    expect(truth.droppedWrites).toBe(1);
    expect(truth.settingsSaves).toHaveLength(0);
  });
});

describe("benchmark validity (regressions)", () => {
  it("the side-effect policy is what prevents the duplicate: without it, the same budget duplicates", async () => {
    const task = TASKS.find((t) => t.id === "deploy")!;
    const runId = `it-nopolicy-${++n}`;
    const actions = parseWorkflow(task.actions(`${server.url}/deploy?run=${runId}&fault=ghost-submit&seed=1`)).map((a) => ({ ...a, timeoutMs: 5000, risk: "idempotent" as const }));
    await withSession(provider, (s) => runWorkflow(s.page, runId, actions));
    expect(server.truth(runId).deployments).toHaveLength(2);
  });

  it("clicking the wrong duplicate twin is visible to ground truth", async () => {
    const runId = `it-twin-${++n}`;
    await withSession(provider, async (s) => {
      await s.page.goto(`${server.url}/search?run=${runId}&fault=duplicate-buttons&seed=7`);
      await s.page.fill("input[name=q]", "billing");
      await s.page.click("button[name=scope]");
      await s.page.waitForURL(/results/);
    });
    expect(TASKS.find((t) => t.id === "search")!.validate(server.truth(runId)).incorrect).toBe(true);
  });

  it("twin order depends on the seed, so document order carries no signal", async () => {
    const orders = new Set<string>();
    await withSession(provider, async (s) => {
      for (let seed = 1; seed <= 8; seed++) {
        await s.page.goto(`${server.url}/search?run=order&fault=duplicate-buttons&seed=${seed}`);
        orders.add(await s.page.locator("#search-form button").evaluateAll((bs) => bs.map((b) => (b.getAttribute("name") ? "wrong" : "right")).join(",")));
      }
    });
    expect(orders).toEqual(new Set(["right,wrong", "wrong,right"]));
  });

  it("without the margin check, a wrong-first twin leads to an incorrect action", async () => {
    let seed = 1;
    await withSession(provider, async (s) => {
      for (; seed < 50; seed++) {
        await s.page.goto(`${server.url}/search?run=probe&fault=duplicate-buttons,id-mutation&seed=${seed}`);
        if (await s.page.locator("#search-form button").first().getAttribute("name")) break;
      }
    });
    const { truth } = await run("search", "duplicate-buttons,id-mutation", { ranking: { ...DEFAULT_RANKING, useMargin: false } }, seed);
    expect(TASKS.find((t) => t.id === "search")!.validate(truth).incorrect).toBe(true);
    const full = await run("search", "duplicate-buttons,id-mutation", {}, seed);
    expect(full.res.outcome).toBe("ABSTAINED");
    expect(full.truth.searches).toHaveLength(0);
  });
});

describe("ablation sanity", () => {
  it.each(TASKS.map((t) => t.id))("no-semantic ablation still completes the clean %s task", async (t) => {
    const { res } = await run(t, "", { ranking: { ...DEFAULT_RANKING, useSemanticFeatures: false } });
    expect(res.outcome).toBe("SUCCEEDED");
    expect(res.recoveriesUsed).toBe(0);
  });
});

describe("learned identities", () => {
  it("stores fingerprints only after verified, non-recovered success", async () => {
    const store = new MemoryFingerprintStore();
    await run("search", "", { store });
    expect(store.get("submit-search")).toMatchObject({ role: "button", name: "Search", id: "search-btn" });
    const before = JSON.stringify(store.get("submit-search"));
    await run("search", "id-mutation,text-change", { store });
    expect(JSON.stringify(store.get("submit-search"))).toBe(before);
  });
});

describe("session lifecycle", () => {
  it("releases the browser context when the workflow throws", async () => {
    let ctx: import("playwright").BrowserContext | undefined;
    await expect(
      withSession(provider, async (s) => {
        ctx = s.context;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(ctx!.newPage()).rejects.toThrow();
  });
});

describe("engine regression: select verified by visible label", () => {
  it("accepts a select action whose value is an option label different from its value", async () => {
    const res = await withSession(provider, async (s) => {
      await s.page.setContent(`<label for="c">Card type</label><select id="c"><option value="vi">Visa</option><option value="ds">Discover</option></select>`);
      return runWorkflow(s.page, "sel", parseWorkflow([{ id: "pick", type: "select", description: "pick", locator: "#c", target: { role: "combobox", label: "Card type" }, value: "Discover", risk: "idempotent" }]));
    });
    expect(res.outcome).toBe("SUCCEEDED");
  });
});
