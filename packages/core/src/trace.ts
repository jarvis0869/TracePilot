import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunResult } from "./engine.js";

/** One persisted execution, as shown by the dashboard. */
export interface TraceRecord {
  id: string;
  createdAt: string;
  scenario: { task: string; title: string; condition: string; faults: string; seed: number };
  session: { provider: string; sessionId: string; viewerUrl?: string | undefined; connectMs: number };
  run: RunResult;
  /** Evaluator-only ground truth from the fixture server. The runtime never sees it. */
  groundTruth?: { verdict: { correct: boolean; incorrect: boolean; duplicate: boolean }; ledger: unknown };
  screenshot?: string;
}

export const TRACE_DIR = ".tracepilot/runs";
const SAFE_ID = /^[A-Za-z0-9_.-]{1,80}$/;

export function writeTrace(rec: TraceRecord, dir = TRACE_DIR, png?: Buffer): void {
  if (!SAFE_ID.test(rec.id)) throw new Error(`unsafe trace id ${rec.id}`);
  mkdirSync(dir, { recursive: true });
  if (png) {
    writeFileSync(join(dir, `${rec.id}.png`), png);
    rec.screenshot = `${rec.id}.png`;
  }
  writeFileSync(join(dir, `${rec.id}.json`), JSON.stringify(rec, null, 2));
}

export function readTrace(id: string, dir = TRACE_DIR): TraceRecord | null {
  if (!SAFE_ID.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8")) as TraceRecord;
  } catch {
    return null;
  }
}

/** Newest first. Files that do not parse as TraceRecord are skipped. */
export function listTraces(dir = TRACE_DIR): TraceRecord[] {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((f) => readTrace(f.slice(0, -5), dir))
    .filter((r): r is TraceRecord => !!r && !!r.run && !!r.scenario)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
