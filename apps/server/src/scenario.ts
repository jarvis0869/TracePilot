import { CONDITIONS, TASKS, type FixtureServer } from "@tracepilot/fixtures";
import { withSession, type BrowserProvider } from "@tracepilot/steel";
import { parseWorkflow, runWorkflow, writeTrace, type TraceRecord } from "@tracepilot/core";

export interface ScenarioInput {
  task: string;
  condition: string;
  seed?: number;
}

/**
 * Run one task under one fault condition on a real browser session, read the
 * evaluator's ground truth, and persist the trace (with a final screenshot).
 * Shared by `pnpm demo`, `pnpm demo:steel` and the dashboard.
 */
export async function runScenario(
  provider: BrowserProvider,
  fixture: FixtureServer,
  input: ScenarioInput,
  opts: { baseUrl?: string; save?: boolean } = {},
): Promise<TraceRecord> {
  const task = TASKS.find((t) => t.id === input.task);
  if (!task) throw new Error(`unknown task ${input.task}`);
  const faults = CONDITIONS[input.condition];
  if (faults === undefined) throw new Error(`unknown condition ${input.condition}`);
  const seed = input.seed ?? 7;
  const id = `${input.task}-${input.condition}-${Date.now().toString(36)}`;
  const base = (opts.baseUrl ?? fixture.url).replace(/\/$/, "");
  const start = `${base}${task.startPath}?run=${id}&fault=${faults}&seed=${seed}`;

  const { run, session, png } = await withSession(provider, async (s) => {
    const run = await runWorkflow(s.page, id, parseWorkflow(task.actions(start)));
    const png = await s.page.screenshot({ type: "png" }).catch(() => undefined);
    return { run, png, session: { provider: s.provider, sessionId: s.sessionId, viewerUrl: s.viewerUrl, connectMs: Math.round(s.connectMs) } };
  });
  await new Promise((r) => setTimeout(r, 150)); // let in-flight requests land
  const ledger = fixture.truth(id);
  const rec: TraceRecord = {
    id,
    createdAt: new Date().toISOString(),
    scenario: { task: task.id, title: task.title, condition: input.condition, faults, seed },
    session,
    run,
    groundTruth: { verdict: task.validate(ledger), ledger },
  };
  if (opts.save !== false) writeTrace(rec, undefined, png);
  return rec;
}
