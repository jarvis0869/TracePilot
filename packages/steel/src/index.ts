/**
 * Browser providers. Steel (Cloud and self-hosted) is the first-class
 * provider; local Playwright Chromium is the development and CI fallback.
 * All providers return the same BrowserSession shape.
 */
export * from "./local.js";
export * from "./steel.js";
