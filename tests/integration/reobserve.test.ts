import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { waitForDomChange } from "../../packages/core/src/classify.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
});
afterAll(async () => browser.close());

describe("waitForDomChange", () => {
  it("reports a late DOM change (fails if the in-page wait throws)", async () => {
    const page = await browser.newPage();
    await page.setContent(`<div id=a></div><script>setTimeout(()=>{document.getElementById('a').textContent='late'},300)</script>`);
    const r = await waitForDomChange(page, 1500, 100);
    expect(r.changed).toBe(true);
    expect(r.ms).toBeGreaterThanOrEqual(250);
    await page.close();
  });
  it("reports no change on a static page after the cap", async () => {
    const page = await browser.newPage();
    await page.setContent(`<div>static</div>`);
    const r = await waitForDomChange(page, 300, 100);
    expect(r.changed).toBe(false);
    expect(r.ms).toBeGreaterThanOrEqual(250);
    await page.close();
  });
});
