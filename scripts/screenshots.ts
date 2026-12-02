/**
 * End-to-end dashboard check and README screenshots.
 * Requires `pnpm dashboard` running. Fails on any console error or failed request.
 *   pnpm screenshots
 */
import { chromium } from "playwright";
import { resolveChromePath } from "@tracepilot/steel";

const BASE = process.env.DASHBOARD_URL ?? "http://127.0.0.1:4310";
const exe = resolveChromePath();
const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
const errors: string[] = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));

const shot = async (name: string, selector?: string) => {
  const target = selector ? page.locator(selector).first() : page;
  await target.screenshot({ path: `docs/images/${name}.png`, ...(selector ? {} : { fullPage: false }) });
  console.log(`  docs/images/${name}.png`);
};

// 1. Overview
await page.goto(`${BASE}/#overview`);
await page.getByRole("heading", { name: "Overview" }).waitFor();
await page.locator("svg[aria-label='Completion by strategy']").waitFor();
await shot("overview");

// 2. Live demo: click the decoy preset; this runs a real browser session.
for (const [label, name] of [["Recover from a redesign", "inspector-recovery"], ["Refuse a decoy outside the dialog", "inspector-decoy"], ["Do not repeat an uncertain write", "inspector-ghost-submit"]] as const) {
  await page.goto(`${BASE}/#demo`);
  await page.getByRole("button", { name: new RegExp(label) }).click();
  await page.waitForURL(/#run\//, { timeout: 60_000 });
  await page.getByRole("heading", { name: "Action timeline" }).waitFor();
  const outcome = await page.locator(".claim .status").first().textContent();
  console.log(`  ${label}: runtime ${outcome}`);
  const ranking = page.locator("svg[aria-label='Candidate ranking']").last();
  if (await ranking.count()) await ranking.scrollIntoViewIfNeeded();
  if (name !== "inspector-decoy") await shot(name);
  if (name === "inspector-decoy") {
    const act = page.locator("details.action", { has: page.locator("svg[aria-label='Candidate ranking']") }).last();
    await act.locator("summary", { hasText: "Rejected candidates" }).click();
    await act.screenshot({ path: "docs/images/ranking-detail.png" });
    console.log("  docs/images/ranking-detail.png");
  }
}

// 3. Benchmarks
await page.goto(`${BASE}/#bench/standard`);
await page.locator("svg[aria-label='Latency per trial']").waitFor();
await page.locator("h2", { hasText: "Completion by strategy" }).locator("..").screenshot({ path: "docs/images/bench-completion.png" });
await page.locator("h2", { hasText: "Reconciling" }).locator("..").screenshot({ path: "docs/images/bench-reconcile.png" });
await page.locator("h2", { hasText: "By fault condition" }).locator("..").screenshot({ path: "docs/images/bench-conditions.png" });
await page.locator("h2", { hasText: "Latency distribution" }).locator("..").screenshot({ path: "docs/images/bench-latency.png" });
await page.goto(`${BASE}/#bench/ablation`);
await page.getByRole("heading", { name: /Ablation/ }).waitFor();
await page.getByRole("heading", { name: /Ablation/ }).locator("..").screenshot({ path: "docs/images/bench-ablation.png" });
console.log("  docs/images/bench-*.png");

// 4. External validation
await page.goto(`${BASE}/#external`);
await page.getByRole("heading", { name: "Decision ledger" }).waitFor();
await page.getByRole("heading", { name: "Decision ledger" }).locator("..").screenshot({ path: "docs/images/external-ledger.png" });
await page.locator("#exp-e2").screenshot({ path: "docs/images/external-e2.png" });
await page.locator("#exp-k1").screenshot({ path: "docs/images/external-k1.png" });
console.log("  docs/images/external-*.png");

await browser.close();
if (errors.length) {
  console.error("Dashboard errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("Dashboard check passed: no console errors, no failed requests.");
