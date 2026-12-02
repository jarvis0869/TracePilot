import { describe, expect, it, vi } from "vitest";
import { SteelProvider, redactSecrets, safeViewerUrl, withSession, type SteelClientLike } from "@tracepilot/steel";
import type { Browser } from "playwright";

function fakes(opts: { connectFails?: boolean } = {}) {
  const calls: string[] = [];
  const client: SteelClientLike = {
    sessions: {
      create: vi.fn(async () => {
        calls.push("create");
        return { id: "sess_1", websocketUrl: "wss://connect.example?apiKey=SECRET&sessionId=sess_1", sessionViewerUrl: "https://app.example/sessions/sess_1?token=SECRET" };
      }),
      release: vi.fn(async () => void calls.push("release")),
    },
  };
  const page = { id: "page" };
  const browser = {
    contexts: () => [{ pages: () => [page], newPage: async () => page }],
    close: vi.fn(async () => void calls.push("close")),
  } as unknown as Browser;
  const connect = vi.fn(async (ws: string) => {
    calls.push(`connect ${ws}`);
    if (opts.connectFails) throw new Error(`connect ECONNREFUSED ${ws}`);
    return browser;
  });
  return { client, connect, calls };
}

describe("SteelProvider lifecycle (mocked Steel API)", () => {
  it("reuses the session's context and page, closes the connection, then releases the session", async () => {
    const f = fakes();
    const p = new SteelProvider({ mode: "cloud", client: f.client, connect: f.connect });
    const s = await p.acquire();
    expect(s).toMatchObject({ provider: "steel-cloud", sessionId: "sess_1", page: { id: "page" }, viewerUrl: "https://app.example/sessions/sess_1" });
    await s.release();
    await s.release(); // idempotent
    expect(f.calls.filter((c) => !c.startsWith("connect"))).toEqual(["create", "close", "release"]);
  });

  it("releases the session when the workflow throws", async () => {
    const f = fakes();
    const p = new SteelProvider({ mode: "cloud", client: f.client, connect: f.connect });
    await expect(withSession(p, async () => { throw new Error("task failed"); })).rejects.toThrow("task failed");
    expect(f.client.sessions.release).toHaveBeenCalledWith("sess_1");
  });

  it("releases the session when the CDP connection fails, and redacts the key from the error", async () => {
    const f = fakes({ connectFails: true });
    const p = new SteelProvider({ mode: "cloud", client: f.client, connect: f.connect });
    const err = await p.acquire().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("SECRET");
    expect(f.client.sessions.release).toHaveBeenCalledWith("sess_1");
  });

  it("rewrites a container-internal websocket host for self-hosted Steel", async () => {
    const f = fakes();
    const p = new SteelProvider({ mode: "self-hosted", client: f.client, connect: f.connect, websocketUrlOverride: "ws://localhost:3000" });
    await (await p.acquire()).release();
    expect(f.calls.find((c) => c.startsWith("connect"))).toMatch(/^connect ws:\/\/localhost:3000\//);
  });

  it("refuses to start without required configuration", () => {
    const prev = { k: process.env.STEEL_API_KEY, b: process.env.STEEL_BASE_URL };
    delete process.env.STEEL_API_KEY;
    delete process.env.STEEL_BASE_URL;
    expect(() => new SteelProvider({ mode: "cloud" })).toThrow(/STEEL_API_KEY/);
    expect(() => new SteelProvider({ mode: "self-hosted" })).toThrow(/STEEL_BASE_URL/);
    if (prev.k) process.env.STEEL_API_KEY = prev.k;
    if (prev.b) process.env.STEEL_BASE_URL = prev.b;
  });
});

describe("secret redaction", () => {
  it("removes API keys and tokens from URLs and messages", () => {
    expect(redactSecrets("wss://connect.steel.dev?apiKey=abc123&sessionId=s")).toBe("wss://connect.steel.dev?apiKey=<redacted>&sessionId=s");
    expect(redactSecrets("ws://user:pw@host/x")).toBe("ws://<redacted>@host/x");
    expect(safeViewerUrl("https://app.steel.dev/sessions/s?token=t")).toBe("https://app.steel.dev/sessions/s");
  });
});
