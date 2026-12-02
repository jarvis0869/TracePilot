/**
 * Fault validity check for P0-B: a hand-adapted oracle (it knows the new ids
 * and labels and skips decoys) must complete every task under every fault.
 * If it cannot, the fault broke the task and the condition is invalid.
 *   BREAKINGWEB_URL=http://127.0.0.1:8080 pnpm external:validate-faults
 */
import { chromium } from "playwright";
import { BW_ADAPT, BW_CONFIRM, BW_HELDOUT, BW_TASKS } from "./tasks.js";
const SET = process.env.SET === "heldout" ? BW_HELDOUT : process.env.SET === "confirm" ? BW_CONFIRM : process.env.SET === "adapt" ? BW_ADAPT : BW_TASKS;
import { P0B_FAULTS, installDomFaults } from "./faults.js";
import { checkConditions, parseWorkflow } from "@tracepilot/core";
const BW = (process.env.BREAKINGWEB_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");
const br = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
for (const task of SET.filter((t) => !process.env.ONLY || t.id === process.env.ONLY)) for (const cond of (["redesign", "decoy", "swap", "ambiguous", "delayed"] as const).filter((c) => (c !== "swap" || P0B_FAULTS[task.id]?.swap) && (c !== "ambiguous" || P0B_FAULTS[task.id]?.ambiguous) && (c !== "delayed" || P0B_FAULTS[task.id]?.delay))) {
  const s = await (await fetch(`${BW}/api/env/${task.env}/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task_id: task.id }) })).json();
  const url = (p: string, q?: string) => `${BW}/env/${task.env}${p}?${q ? q + "&" : ""}session=${s.session_id}&agent_mode=1`;
  const ctx = await br.newContext(); const f = await installDomFaults(ctx, task.id, cond); const page = await ctx.newPage();
  const sw = P0B_FAULTS[task.id]!.swap;
  const renames = cond === "redesign" ? P0B_FAULTS[task.id]!.renames : cond === "swap" && sw ? [{ css: sw.target.css, label: sw.rename.label }] : [];
  let err = "";
  for (const a of parseWorkflow(task.write(url))) {
    try {
      if (a.type === "navigate") { await page.goto(a.url!); continue; }
      // Oracle locator: the recorded selector, adapted by hand-written rules to the fault.
      let sel = a.locator!.replace(/#([\w-]+)/g, "#$1-r2");
      for (const r of renames) {
        if (r.text) sel = sel.replace(`:text-is("${r.text}")`, `:text-is("${r.newText ?? r.label}")`);
        else { const old = r.css.match(/aria-label="([^"]+)"\]$/)?.[1]; if (old) sel = sel.replace(`[aria-label="${old}"]`, `[aria-label="${r.label}"]`); }
      }
      // ambiguous: the oracle knows the order row (rh_cancel_pending_order is the only ambiguous task).
      if (cond === "ambiguous" && a.id === "cancel") sel = '.rh-orders__row:has-text("MSFT") button[aria-label="Cancel order"]';
      const loc = page.locator(sel + ":not([data-decoy])").first(); if (process.env.ONLY) console.log("  ", a.id, sel, await loc.count());
      if (a.type === "click") await loc.click({ timeout: 5000 }); else if (a.type === "fill") await loc.fill(a.value!, { timeout: 5000 }); else if (a.type === "select") await loc.selectOption(a.value!, { timeout: 5000 });
    } catch (e) { err = `${a.id}: ${String(e).split("\n")[0]!.slice(0, 90)}`; break; }
  }
  await page.waitForTimeout(600);
  await page.goto(url(task.check.path, task.check.query));
  const ok = (await checkConditions(page, task.check.present, 3000)).ok;
  const ev = await (await fetch(`${BW}/api/env/${task.env}/evaluate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session_id: s.session_id }) })).json();
  console.log(task.id.padEnd(26), cond.padEnd(9), "oracle:", ev.success ? "COMPLETES" : "FAILS", "re-read:", ok, "decoyClicks:", f.decoyClicks(), err);
  await ctx.close();
}
await br.close();
