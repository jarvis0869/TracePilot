import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

/**
 * A live browser session handed to the execution engine. Providers own the
 * lifecycle; the engine only ever sees a Page and a release() function.
 */
export interface BrowserSession {
  provider: ProviderKind;
  /** Provider-specific session id (Steel session id for Steel providers). */
  sessionId: string;
  page: Page;
  context: BrowserContext;
  /** Optional human-facing viewer URL. Never contains credentials. */
  viewerUrl?: string;
  connectMs: number;
  release(): Promise<void>;
}

export type ProviderKind = "local" | "steel-cloud" | "steel-self-hosted";

export interface BrowserProvider {
  kind: ProviderKind;
  acquire(): Promise<BrowserSession>;
}

export interface LocalProviderOptions {
  headless?: boolean;
  /** Explicit Chrome/Chromium binary. Falls back to TP_CHROME_PATH, then common system paths, then Playwright's bundled Chromium. */
  executablePath?: string;
  viewport?: { width: number; height: number };
}

const SYSTEM_CHROME_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function resolveChromePath(explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (process.env.TP_CHROME_PATH) return process.env.TP_CHROME_PATH;
  if (process.env.TP_USE_BUNDLED_CHROMIUM === "1") return undefined;
  return SYSTEM_CHROME_PATHS.find((p) => existsSync(p));
}

/** Local Playwright Chromium. Development fallback, also the CI provider. */
export class LocalProvider implements BrowserProvider {
  readonly kind = "local" as const;
  private browser: Browser | undefined;
  private seq = 0;

  constructor(private readonly opts: LocalProviderOptions = {}) {}

  private async getBrowser(): Promise<Browser> {
    if (!this.browser || !this.browser.isConnected()) {
      const executablePath = resolveChromePath(this.opts.executablePath);
      this.browser = await chromium.launch({
        headless: this.opts.headless ?? true,
        ...(executablePath ? { executablePath } : {}),
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    }
    return this.browser;
  }

  async acquire(): Promise<BrowserSession> {
    const t0 = performance.now();
    const browser = await this.getBrowser();
    const context = await browser.newContext({ viewport: this.opts.viewport ?? { width: 1280, height: 800 } });
    const page = await context.newPage();
    const connectMs = performance.now() - t0;
    let released = false;
    return {
      provider: "local",
      sessionId: `local-${process.pid}-${++this.seq}`,
      page,
      context,
      connectMs,
      release: async () => {
        if (released) return;
        released = true;
        await context.close().catch(() => undefined);
      },
    };
  }

  /** Close the underlying browser process. Contexts are per-session; the process is shared. */
  async close(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
    this.browser = undefined;
  }
}

/**
 * Run `fn` with a session and guarantee release on success, exception, or timeout.
 */
export async function withSession<T>(
  provider: BrowserProvider,
  fn: (s: BrowserSession) => Promise<T>,
): Promise<T> {
  const session = await provider.acquire();
  try {
    return await fn(session);
  } finally {
    await session.release();
  }
}
