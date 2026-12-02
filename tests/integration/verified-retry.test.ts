import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { LocalProvider } from "@tracepilot/steel";
import { parseWorkflow, runWithVerifiedRetry } from "@tracepilot/core";

/**
 * A simulated app at http://app.test with one server-side flag. Its write
 * endpoint can (a) fail without committing, (b) commit and then return an
 * error, or (c) succeed. The state page is the authoritative re-read.
 */
type Mode = "ok" | "uncommitted-error" | "committed-error";
async function app(page: Page, modes: Mode[], statePage: "normal" | "broken" = "normal") {
  const server = { commits: 0, calls: 0 };
  await page.route("http://app.test/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/save" && route.request().method() === "POST") {
      const mode = modes[server.calls++] ?? "ok";
      if (mode !== "uncommitted-error") server.commits++;
      return route.fulfill({ status: mode === "ok" ? 200 : 503, body: mode === "ok" ? "saved" : "error" });
    }
    if (url.pathname === "/state")
      return route.fulfill({ contentType: "text/html", body: statePage === "broken" ? "<p>loading…</p>" : `<p id="state">${server.commits > 0 ? "enabled" : "disabled"}</p>` });
    return route.fulfill({
      contentType: "text/html",
      body: `<button id="save" onclick="fetch('/save',{method:'POST'}).then(r=>document.getElementById('msg').textContent=r.ok?'Saved':'Error')">Save</button><p id="msg"></p>`,
    });
  });
  return server;
}

const write = parseWorkflow([
  { id: "open", type: "navigate", description: "open", url: "http://app.test/", risk: "read-only" },
  { id: "save", type: "click", description: "save", locator: "#save", target: { role: "button", name: "Save" }, risk: "side-effecting", postconditions: [{ kind: "text", selector: "#msg", contains: "Saved" }] },
]).map((a) => ({ ...a, timeoutMs: 4000 }));
const check = { url: "http://app.test/state", present: [{ kind: "text" as const, selector: "#state", contains: "enabled" }], absent: [{ kind: "text" as const, selector: "#state", contains: "disabled" }], timeoutMs: 1000 };

let provider: LocalProvider;
beforeAll(() => {
  provider = new LocalProvider();
});
afterAll(() => provider.close());

describe("verified-absence retry (experimental)", () => {
  it("retries a write that failed without committing, and commits exactly once", async () => {
    const s = await provider.acquire();
    const server = await app(s.page, ["uncommitted-error", "ok"]);
    const r = await runWithVerifiedRetry(s.page, "t1", write, check, { verifyTimeoutMs: 800 });
    await s.release();
    expect(r.outcome).toBe("SUCCEEDED");
    expect(r.retries).toBe(1);
    expect(server.commits).toBe(1);
  });

  it("does not retry when the write committed but the client saw an error", async () => {
    const s = await provider.acquire();
    const server = await app(s.page, ["committed-error"]);
    const r = await runWithVerifiedRetry(s.page, "t2", write, check, { verifyTimeoutMs: 800 });
    await s.release();
    expect(r.outcome).toBe("SUCCEEDED");
    expect(r.retries).toBe(0);
    expect(server.calls).toBe(1);
    expect(server.commits).toBe(1);
  });

  it("abstains, without retrying, when the re-read is inconclusive", async () => {
    const s = await provider.acquire();
    const server = await app(s.page, ["uncommitted-error"], "broken");
    const r = await runWithVerifiedRetry(s.page, "t3", write, check, { verifyTimeoutMs: 800 });
    await s.release();
    expect(r).toMatchObject({ outcome: "ABSTAINED", indeterminate: true, retries: 0 });
    expect(server.calls).toBe(1);
  });

  it("stops at the retry budget when the write never persists", async () => {
    const s = await provider.acquire();
    const server = await app(s.page, ["uncommitted-error", "uncommitted-error", "uncommitted-error", "uncommitted-error"]);
    const r = await runWithVerifiedRetry(s.page, "t4", write, check, { verifyTimeoutMs: 800, maxRetries: 2 });
    await s.release();
    expect(r.outcome).toBe("FAILED");
    expect(server.calls).toBe(3);
    expect(server.commits).toBe(0);
  });
});

describe("engine regression: select verified by visible label", () => {
  it("accepts a select action whose value is an option label different from its value", async () => {
    const s = await provider.acquire();
    await s.page.setContent(`<label for="c">Card type</label><select id="c"><option value="vi">Visa</option><option value="ds">Discover</option></select>`);
    const { runWorkflow } = await import("@tracepilot/core");
    const res = await runWorkflow(s.page, "sel", parseWorkflow([{ id: "pick", type: "select", description: "pick", locator: "#c", target: { role: "combobox", label: "Card type" }, value: "Discover", risk: "idempotent" }]));
    await s.release();
    expect(res.outcome).toBe("SUCCEEDED");
  });
});

describe("Similo port: capture", () => {
  it("captures the attributes of the located element", async () => {
    const s = await provider.acquire();
    await s.page.setContent(`<main><button id="b" class="btn">Save settings</button><button>Cancel</button></main>`);
    const { captureSimilo, similoLocate } = await import("../../benchmarks/external/similo.js");
    const a = await captureSimilo(s.page, s.page.locator("#b"));
    expect(a).toMatchObject({ tag: "button", id: "b", visible_text: "save settings", is_button: "yes" });
    await s.page.evaluate(() => { const b = document.getElementById("b")!; b.id = "b-r2"; });
    const hit = await similoLocate(s.page, a!);
    expect(await hit!.locator.textContent()).toBe("Save settings");
    await s.release();
  });
});
