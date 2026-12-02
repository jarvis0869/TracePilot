import { existsSync, readFileSync } from "node:fs";

export interface Trial {
  trial: number;
  strategy: string;
  task: string;
  split: "dev" | "holdout";
  condition: string;
  faults: string;
  seed: number;
  reported: "SUCCEEDED" | "ABSTAINED" | "FAILED";
  indeterminate: boolean;
  correct: boolean;
  incorrect: boolean;
  duplicate: boolean;
  recoveriesAttempted: number;
  recoveriesSucceeded: number;
  recoveryMs: number;
  sessionMs: number;
  totalMs: number;
  failedAction?: string;
  reason?: string;
  provider: string;
  sessionId: string;
  worker: number;
}

export interface Rate {
  k: number;
  n: number;
  p: number | null;
  lo: number | null;
  hi: number | null;
}

/** Wilson score interval (95%). Better than the normal approximation at small n and near 0 or 1. */
export function wilson(k: number, n: number, z = 1.959964): Rate {
  if (n === 0) return { k, n, p: null, lo: null, hi: null };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { k, n, p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** Nearest-rank percentile. */
export function percentile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]!;
}

export interface Summary {
  n: number;
  /** Ground truth says the task completed correctly, with no wrong or duplicate effect. */
  verifiedCompletion: Rate;
  /** Strategy reported success AND ground truth agrees. */
  confirmedCompletion: Rate;
  /** Strategy reported success but ground truth disagrees. */
  silentFailure: Rate;
  incorrectAction: Rate;
  duplicateSideEffect: Rate;
  abstention: Rate;
  indeterminate: Rate;
  /** Action-level: recoveries that the runtime reported as successful / recoveries executed. */
  recoverySuccess: Rate;
  /**
   * Trials with at least one reported-successful recovery in which ground truth shows harm:
   * an incorrect action, a duplicate, or a reported success that is not correct.
   * A later, separate abstention in the same trial is not a false recovery.
   */
  falseRecovery: Rate;
  latencyMs: { p50: number | null; p95: number | null; p99: number | null; mean: number | null };
  recoveryMsMean: number | null;
}

export function summarize(ts: Trial[]): Summary {
  const n = ts.length;
  const count = (f: (t: Trial) => boolean) => ts.filter(f).length;
  const ok = (t: Trial) => t.correct && !t.incorrect && !t.duplicate;
  const lat = ts.map((t) => t.totalMs);
  const rAtt = ts.reduce((s, t) => s + t.recoveriesAttempted, 0);
  const rOk = ts.reduce((s, t) => s + t.recoveriesSucceeded, 0);
  const withRec = ts.filter((t) => t.recoveriesSucceeded > 0);
  return {
    n,
    verifiedCompletion: wilson(count(ok), n),
    confirmedCompletion: wilson(count((t) => t.reported === "SUCCEEDED" && ok(t)), n),
    silentFailure: wilson(count((t) => t.reported === "SUCCEEDED" && !ok(t)), n),
    incorrectAction: wilson(count((t) => t.incorrect), n),
    duplicateSideEffect: wilson(count((t) => t.duplicate), n),
    abstention: wilson(count((t) => t.reported === "ABSTAINED"), n),
    indeterminate: wilson(count((t) => t.indeterminate), n),
    recoverySuccess: wilson(rOk, rAtt),
    falseRecovery: wilson(withRec.filter((t) => t.incorrect || t.duplicate || (t.reported === "SUCCEEDED" && !ok(t))).length, withRec.length),
    latencyMs: {
      p50: percentile(lat, 0.5),
      p95: percentile(lat, 0.95),
      p99: percentile(lat, 0.99),
      mean: n ? Math.round(lat.reduce((a, b) => a + b, 0) / n) : null,
    },
    recoveryMsMean: rAtt ? Math.round(ts.reduce((s, t) => s + t.recoveryMs, 0) / Math.max(1, count((t) => t.recoveriesAttempted > 0))) : null,
  };
}

export function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    m.set(k, [...(m.get(k) ?? []), x]);
  }
  return m;
}

const CSV_COLS: (keyof Trial)[] = [
  "trial", "strategy", "task", "split", "condition", "faults", "seed", "reported", "indeterminate", "correct", "incorrect", "duplicate",
  "recoveriesAttempted", "recoveriesSucceeded", "recoveryMs", "sessionMs", "totalMs", "failedAction", "reason", "provider", "sessionId", "worker",
];

export function toCsv(ts: Trial[]): string {
  const cell = (v: unknown) => {
    const s = v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [CSV_COLS.join(","), ...ts.map((t) => CSV_COLS.map((c) => cell(t[c])).join(","))].join("\n") + "\n";
}

export interface Profile {
  env: {
    profile: string;
    git: { commit: string | null; dirty: boolean; changed?: string[] };
    browser: string | null;
    provider: string;
    node: string;
    packages: Record<string, string | null>;
    hardware: Record<string, unknown>;
    config: { trials: number; concurrency: number; actionTimeoutMs: number; seeds: number[]; tasks: string[]; conditions: string[]; notApplicable: string[] };
    startedAt: string;
    finishedAt: string;
  };
  overall: Record<string, Summary>;
  clean: Record<string, Summary>;
  byCondition: Record<string, Summary>;
  bySplit: Record<string, Summary>;
  trials: Trial[];
}

/** Load a results directory. Metrics are recomputed from raw trials, so definitions can change without rerunning trials. */
export function loadProfile(dir: string): Profile | null {
  if (!existsSync(`${dir}/trials.jsonl`)) return null;
  const env = JSON.parse(readFileSync(`${dir}/summary.json`, "utf8")).env as Profile["env"];
  const trials: Trial[] = readFileSync(`${dir}/trials.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const by = (xs: Trial[], k: (t: Trial) => string) => Object.fromEntries([...groupBy(xs, k)].map(([g, v]) => [g, summarize(v)]));
  const faulted = trials.filter((t) => t.condition !== "clean");
  return {
    env,
    overall: by(faulted, (t) => t.strategy),
    clean: by(trials.filter((t) => t.condition === "clean"), (t) => t.strategy),
    byCondition: by(faulted, (t) => `${t.strategy}|${t.condition}`),
    bySplit: by(faulted, (t) => `${t.strategy}|${t.split}`),
    trials,
  };
}
