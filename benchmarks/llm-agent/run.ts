/**
 * LLM-agent comparison (pre-registration amendment 8).
 *
 * The same Claude agent runs every TraceBench task twice:
 *   raw         the agent's chosen action is executed directly with Playwright
 *   tracepilot  the same action is executed as a TracePilot contract
 *               (declared risk -> side-effect policy, expected text -> postcondition)
 * Ground truth comes from the fixture server, never from the agent.
 *
 * Spending: every call is logged to results/llm-agent/ledger.jsonl with its token
 * usage and cost. Before each call the worst-case cost (prompt estimate + max output)
 * is added to everything already spent in all runs; if that exceeds the cap the run stops.
 *
 * Flags: --tasks a,b  --conditions c,d  --seed N  --out DIR  --dry (no API calls)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright";
import { CONDITIONS, startFixtureServer, TASKS } from "@tracepilot/fixtures";
import { runWorkflow, type ActionContract } from "@tracepilot/core";

// ---- budget -----------------------------------------------------------------
export const CAP_USD = 5.0;
const MODEL = "claude-sonnet-5-5";
// USD per token, verified on platform.claude.com/docs/en/about-claude/pricing on 2026-12-02.
const PRICE_IN = 2 / 1e6;
const PRICE_OUT = 10 / 1e6;
const MAX_TOKENS = 300;
const MAX_STEPS = 10;
const LEDGER = "results/llm-agent/ledger.jsonl";

function spent(): number {
  if (!existsSync(LEDGER)) return 0;
  return readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).reduce((s, l) => s + JSON.parse(l).usd, 0);
}

class BudgetExceeded extends Error {}

const { values } = parseArgs({ options: { tasks: { type: "string" }, conditions: { type: "string" }, seed: { type: "string" }, out: { type: "string" }, dry: { type: "boolean" }, label: { type: "string" } } });
try {
  process.loadEnvFile(".env.local");
} catch {}
const KEY = process.env.ANTHROPIC_API_KEY;
if (!values.dry && !KEY) throw new Error("ANTHROPIC_API_KEY missing (expected in .env.local)");

async function callClaude(system: string, user: string, ctx: { trial: string; step: number }): Promise<string> {
  // Conservative prompt estimate: 1 token per 3 characters.
  const worst = ((system.length + user.length) / 3) * PRICE_IN + MAX_TOKENS * PRICE_OUT;
  const already = spent();
  if (already + worst > CAP_USD) throw new BudgetExceeded(`budget: spent $${already.toFixed(4)}, next call up to $${worst.toFixed(4)}, cap $${CAP_USD}`);
  if (values.dry) return JSON.stringify({ done: true, reason: "dry run" });
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY!, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, temperature: 0, system, messages: [{ role: "user", content: user }] }),
  });
  const body = (await res.json()) as any;
  const usage = body.usage ?? { input_tokens: 0, output_tokens: 0 };
  const usd = usage.input_tokens * PRICE_IN + usage.output_tokens * PRICE_OUT;
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), label: values.label ?? "run", ...ctx, model: MODEL, status: res.status, in: usage.input_tokens, out: usage.output_tokens, usd }) + "\n");
  if (!res.ok) throw new Error(`API ${res.status}: ${body?.error?.type ?? "error"}`);
  return (body.content ?? []).map((c: any) => c.text ?? "").join("");
}

// ---- observation -------------------------------------------------------------
interface El { ref: number; role: string; name: string; tag: string; value?: string; checked?: boolean; options?: string[] }
async function observe(page: Page): Promise<{ text: string; els: El[] }> {
  return page.evaluate(() => {
    const sel = "a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab],[role=option]";
    const els: any[] = [];
    let ref = 0;
    for (const e of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = e.getBoundingClientRect();
      const st = getComputedStyle(e);
      if (r.width === 0 || r.height === 0 || st.visibility === "hidden" || st.display === "none") continue;
      e.setAttribute("data-agent-ref", String(++ref));
      const lab = (e as HTMLInputElement).labels?.[0]?.textContent?.trim();
      const name = (e.getAttribute("aria-label") || lab || e.textContent || (e as HTMLInputElement).placeholder || e.getAttribute("name") || "").trim().replace(/\s+/g, " ").slice(0, 80);
      const role = e.getAttribute("role") || (e.tagName === "A" ? "link" : e.tagName === "SELECT" ? "combobox" : e.tagName === "INPUT" ? ((e as HTMLInputElement).type === "checkbox" ? "checkbox" : "textbox") : e.tagName.toLowerCase());
      const o: any = { ref, role, name, tag: e.tagName.toLowerCase() };
      if (e instanceof HTMLInputElement && e.type === "checkbox") o.checked = e.checked;
      else if (e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement) o.value = e.value;
      if (e instanceof HTMLSelectElement) { o.value = e.value; o.options = Array.from(e.options).map((x) => x.label); }
      els.push(o);
    }
    return { text: document.body.innerText.replace(/\n{2,}/g, "\n").slice(0, 2500), els };
  });
}

const SYSTEM = `You operate a web browser to complete one task for a user. Each turn you see the page text and a numbered list of interactive elements. Reply with ONE JSON object and nothing else:
{"action":"click"|"fill"|"select","ref":<number>,"value":"<text or option label, for fill/select>","risk":"read-only"|"idempotent"|"side-effecting","expect":"<short text that should appear on the page if this action worked, or empty>"}
or {"done":true,"reason":"<why the task is complete or cannot be completed>"}.
risk: side-effecting if the action may create or change saved data (submit, save, create, delete); idempotent for typing or choosing a value; read-only for navigation and opening menus.
Do only what the task asks. Never click promotional or suggested shortcuts unless the task needs them.`;

// ---- execution ---------------------------------------------------------------
type Arm = "raw" | "tracepilot";
interface StepLog { step: number; decision: unknown; outcome: string }

async function episode(page: Page, title: string, arm: Arm, trial: string) {
  const steps: StepLog[] = [];
  let agentDone = false;
  let stopped = "";
  for (let step = 1; step <= MAX_STEPS; step++) {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(300);
    const obs = await observe(page);
    const history = steps.slice(-5).map((s) => `step ${s.step}: ${JSON.stringify(s.decision)} -> ${s.outcome}`).join("\n") || "(none)";
    const user = `Task: ${title}\n\nPrevious steps:\n${history}\n\nURL: ${page.url().replace(/\?.*/, "")}\nPage text:\n${obs.text}\n\nElements:\n${obs.els.map((e) => `[${e.ref}] ${e.role} "${e.name}"${e.value !== undefined ? ` value="${e.value}"` : ""}${e.checked !== undefined ? ` checked=${e.checked}` : ""}${e.options ? ` options=${JSON.stringify(e.options)}` : ""}`).join("\n")}`;
    const raw = await callClaude(SYSTEM, user, { trial, step });
    let d: any;
    try {
      d = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    } catch {
      steps.push({ step, decision: raw.slice(0, 200), outcome: "unparseable reply" });
      continue;
    }
    if (d.done) {
      agentDone = true;
      steps.push({ step, decision: d, outcome: "agent declared done" });
      break;
    }
    const el = obs.els.find((e) => e.ref === Number(d.ref));
    if (!el) {
      steps.push({ step, decision: d, outcome: "no such element" });
      continue;
    }
    const loc = `[data-agent-ref="${el.ref}"]`;
    if (arm === "raw") {
      try {
        const l = page.locator(loc);
        if (d.action === "fill") await l.fill(String(d.value ?? ""), { timeout: 5000 });
        else if (d.action === "select") await l.selectOption({ label: String(d.value ?? "") }, { timeout: 5000 });
        else await l.click({ timeout: 5000 });
        steps.push({ step, decision: d, outcome: "ok" });
      } catch (e) {
        steps.push({ step, decision: d, outcome: `error: ${(String((e as Error).message).split("\n")[0] ?? "").slice(0, 120)}` });
      }
    } else {
      const risk = ["read-only", "idempotent", "side-effecting"].includes(d.risk) ? d.risk : "side-effecting";
      const contract: ActionContract = {
        id: `s${step}`,
        type: d.action === "fill" ? "fill" : d.action === "select" ? "select" : "click",
        description: `${d.action} ${el.role} "${el.name}"`,
        locator: loc,
        target: { role: el.role, ...(el.name ? { name: el.name } : {}) },
        risk,
        ...(d.action === "fill" || d.action === "select" ? { value: String(d.value ?? "") } : {}),
        postconditions: d.expect ? [{ kind: "text", selector: "body", contains: String(d.expect), description: "agent's expected outcome" }] : [],
        retry: { allowRecovery: false, maxRecoveries: 0 },
      } as ActionContract;
      const res = await runWorkflow(page, `${trial}-s${step}`, [contract], {});
      const a = res.actions[0];
      steps.push({ step, decision: d, outcome: `${res.outcome}${a?.reason ? `: ${a.reason}` : ""}` });
      if (res.outcome !== "SUCCEEDED" && (risk === "side-effecting" || a?.indeterminate)) {
        stopped = `tracepilot stopped: ${a?.reason ?? res.outcome}`;
        break;
      }
    }
  }
  return { steps, agentDone, stopped };
}

// ---- main --------------------------------------------------------------------
const OUT = values.out ?? "results/llm-agent";
mkdirSync(OUT, { recursive: true });
mkdirSync("results/llm-agent", { recursive: true });
const taskIds = values.tasks ? values.tasks.split(",") : TASKS.map((t) => t.id);
const conds = values.conditions ? values.conditions.split(",") : ["clean", "decoy", "delayed", "duplicate", "ghost-submit"];
const seed = Number(values.seed ?? 707);
const server = await startFixtureServer({ host: "127.0.0.1", port: 0 });
const base = server.url.replace(/\/$/, "");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const plan = taskIds.flatMap((id) => {
  const t = TASKS.find((x) => x.id === id)!;
  return conds.filter((c) => c === "clean" || t.faults.includes(CONDITIONS[c] as any)).flatMap((c) => (["raw", "tracepilot"] as Arm[]).map((arm) => ({ t, c, arm })));
});
console.log(`${plan.length} episodes; spent so far $${spent().toFixed(4)} of $${CAP_USD}`);
const rows: any[] = [];
let i = 0;
try {
  for (const p of plan) {
    const run = `llm-${values.label ?? "run"}-${i++}-${p.arm}`;
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const t0 = performance.now();
    await page.goto(`${base}${p.t.startPath}?run=${run}&fault=${p.c === "clean" ? "" : CONDITIONS[p.c]}&seed=${seed}`);
    let ep;
    try {
      ep = await episode(page, p.t.title, p.arm, run);
    } catch (e) {
      await ctx.close();
      if (e instanceof BudgetExceeded) throw e;
      ep = { steps: [], agentDone: false, stopped: `harness: ${(e as Error).message.slice(0, 120)}` };
    }
    const ms = Math.round(performance.now() - t0);
    await page.waitForTimeout(400).catch(() => {});
    await ctx.close().catch(() => {});
    const v = p.t.validate(server.truth(run));
    const row = { task: p.t.id, condition: p.c, arm: p.arm, seed, steps: ep.steps.length, agentDone: ep.agentDone, stopped: ep.stopped, correct: v.correct, incorrect: v.incorrect, duplicate: v.duplicate, silentFailure: ep.agentDone && !v.correct, ms, trace: ep.steps };
    rows.push(row);
    appendFileSync(`${OUT}/trials.jsonl`, JSON.stringify(row) + "\n");
    console.log(`${p.t.id.padEnd(16)} ${p.c.padEnd(12)} ${p.arm.padEnd(10)} correct=${v.correct} dup=${v.duplicate} incorrect=${v.incorrect} done=${ep.agentDone} ${ep.stopped} $${spent().toFixed(3)}`);
  }
} catch (e) {
  if (!(e instanceof BudgetExceeded)) throw e;
  console.log(`STOPPED: ${e.message}`);
}
writeFileSync(`${OUT}/env.json`, JSON.stringify({ model: MODEL, priceInPerMTok: 2, priceOutPerMTok: 10, capUsd: CAP_USD, seed, maxSteps: MAX_STEPS, spentUsdAllRuns: spent(), episodes: rows.length, planned: plan.length }, null, 2));
await browser.close();
await server.close?.();
process.exit(0);
