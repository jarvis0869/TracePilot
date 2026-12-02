import Steel from "steel-sdk";
import { chromium, type Browser } from "playwright";
import type { BrowserProvider, BrowserSession } from "./local.js";

/**
 * Steel provider. Follows the documented pattern
 * (steel.dev/docs/integrations/playwright):
 *   sessions.create() -> connectOverCDP(websocketUrl) -> contexts()[0]
 *   -> browser.close() -> sessions.release(id)   (always, in finally)
 *
 * Cloud:       STEEL_API_KEY, default base URL https://api.steel.dev
 * Self-hosted: STEEL_BASE_URL (e.g. http://localhost:3000); no API key is checked.
 */
export interface SteelProviderOptions {
  mode: "cloud" | "self-hosted";
  apiKey?: string;
  baseURL?: string;
  /** Hard session timeout on Steel's side, so leaked sessions still end. */
  sessionTimeoutMs?: number;
  /** Self-hosted only: replace the websocket host if Steel reports a container-internal address. */
  websocketUrlOverride?: string;
  /** Injection points for tests. */
  client?: SteelClientLike;
  connect?: (wsUrl: string) => Promise<Browser>;
}

export interface SteelClientLike {
  sessions: {
    create(body?: { timeout?: number }): Promise<{ id: string; websocketUrl: string; sessionViewerUrl: string }>;
    release(id: string): Promise<unknown>;
  };
}

/** Remove credentials and query strings from anything that might be logged. */
export function redactSecrets(s: string): string {
  return s
    .replace(/([?&](api[_-]?key|token|apiKey|steel[_-]?api[_-]?key)=)[^&\s"']+/gi, "$1<redacted>")
    .replace(/(wss?:\/\/)[^/\s@]+@/gi, "$1<redacted>@");
}

/** Strip any query string from a viewer URL before it is stored or displayed. */
export function safeViewerUrl(u: string | undefined): string | undefined {
  if (!u) return undefined;
  try {
    const url = new URL(u);
    url.search = "";
    url.username = url.password = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

const live = new Set<() => Promise<void>>();
let hooked = false;
/** Release every live Steel session on SIGINT/SIGTERM so interrupted runs do not leak billable sessions. */
function hookSignals() {
  if (hooked) return;
  hooked = true;
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.once(sig, async () => {
      await Promise.allSettled([...live].map((r) => r()));
      process.exit(130);
    });
}

export class SteelProvider implements BrowserProvider {
  readonly kind: "steel-cloud" | "steel-self-hosted";
  private readonly client: SteelClientLike;
  private readonly connect: (wsUrl: string) => Promise<Browser>;

  constructor(private readonly opts: SteelProviderOptions) {
    this.kind = opts.mode === "cloud" ? "steel-cloud" : "steel-self-hosted";
    const apiKey = opts.apiKey ?? process.env.STEEL_API_KEY;
    const baseURL = opts.baseURL ?? process.env.STEEL_BASE_URL;
    if (!opts.client) {
      if (opts.mode === "cloud" && !apiKey) throw new Error("Steel Cloud requires STEEL_API_KEY");
      if (opts.mode === "self-hosted" && !baseURL) throw new Error("Self-hosted Steel requires STEEL_BASE_URL (e.g. http://localhost:3000)");
    }
    this.client =
      opts.client ??
      (new Steel({
        steelAPIKey: apiKey ?? null,
        ...(baseURL ? { baseURL } : {}),
      }) as unknown as SteelClientLike);
    this.connect = opts.connect ?? ((ws) => chromium.connectOverCDP(ws));
  }

  async acquire(): Promise<BrowserSession> {
    hookSignals();
    const t0 = performance.now();
    const s = await this.client.sessions.create({ timeout: this.opts.sessionTimeoutMs ?? 5 * 60_000 });
    let browser: Browser | undefined;
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      live.delete(release);
      await browser?.close().catch(() => undefined); // ends the CDP connection only
      await this.client.sessions.release(s.id).catch(() => undefined); // ends the Steel session
    };
    live.add(release);
    try {
      let ws = s.websocketUrl;
      if (this.opts.websocketUrlOverride) {
        const o = new URL(this.opts.websocketUrlOverride);
        const u = new URL(ws);
        u.protocol = o.protocol;
        u.host = o.host;
        ws = u.toString();
      }
      browser = await this.connect(ws);
      const context = browser.contexts()[0];
      if (!context) throw new Error("Steel session exposed no browser context");
      const page = context.pages()[0] ?? (await context.newPage());
      const viewerUrl = safeViewerUrl(s.sessionViewerUrl);
      return {
        provider: this.kind,
        sessionId: s.id,
        page,
        context,
        ...(viewerUrl ? { viewerUrl } : {}),
        connectMs: performance.now() - t0,
        release,
      };
    } catch (e) {
      await release();
      throw new Error(`Steel connect failed for session ${s.id}: ${redactSecrets(String((e as Error).message))}`);
    }
  }
}

/**
 * Pick a provider from the environment:
 *   TP_PROVIDER=steel-cloud | steel-self-hosted | local (default local)
 */
export function providerFromEnv(): Promise<BrowserProvider> {
  return import("./local.js").then(({ LocalProvider }) => {
    const p = process.env.TP_PROVIDER ?? "local";
    if (p === "steel-cloud") return new SteelProvider({ mode: "cloud" });
    if (p === "steel-self-hosted") {
      const override = process.env.STEEL_WS_OVERRIDE;
      return new SteelProvider({ mode: "self-hosted", ...(override ? { websocketUrlOverride: override } : {}) });
    }
    if (p === "local") return new LocalProvider({ headless: process.env.HEADED !== "1" });
    throw new Error(`Unknown TP_PROVIDER: ${p}`);
  });
}
