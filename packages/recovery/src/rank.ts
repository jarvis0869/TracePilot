import type { ElementFingerprint, TargetFingerprint } from "./fingerprint.js";
import { normalizeText, textSimilarity } from "./similarity.js";

export type ActionKind = "click" | "fill" | "select" | "read" | "assert" | "navigate";

export type Feature = "name" | "role" | "label" | "container" | "stable" | "structure" | "neighbors" | "path";

export interface Weights {
  name: number;
  role: number;
  label: number;
  container: number;
  stable: number;
  structure: number;
  neighbors: number;
  path: number;
}

export const DEFAULT_WEIGHTS: Weights = {
  name: 0.35,
  role: 0.2,
  label: 0.1,
  container: 0.2,
  stable: 0.1,
  structure: 0.05,
  neighbors: 0.1,
  path: 0.1,
};

export interface RankingPolicy {
  weights: Weights;
  /** Minimum total score for the top candidate. */
  minScore: number;
  /** Minimum gap between rank 1 and rank 2. */
  minMargin: number;
  /** Ablation switches. */
  useContainer: boolean;
  useMargin: boolean;
  /** When false, only name/text similarity is used (no semantic fingerprint). */
  useSemanticFeatures: boolean;
  /**
   * EXPERIMENTAL (C1). Also score nearby text and ancestor path. Only applies
   * when the target carries them, i.e. it was learned from a verified run.
   * Context features never count as identity evidence.
   */
  useContextFeatures?: boolean;
}

export const DEFAULT_RANKING: RankingPolicy = {
  weights: DEFAULT_WEIGHTS,
  minScore: 0.55,
  minMargin: 0.1,
  useContainer: true,
  useMargin: true,
  useSemanticFeatures: true,
};

export interface Contribution {
  feature: Feature;
  /** Raw similarity in [0,1] for this feature. */
  similarity: number;
  /** Effective weight after renormalization over the features the target specifies. */
  weight: number;
  /** similarity × weight. Contributions sum to the total score. */
  contribution: number;
  detail: string;
}

export interface ScoredCandidate {
  cid: number;
  fingerprint: ElementFingerprint;
  score: number;
  contributions: Contribution[];
}

export interface RejectedCandidate {
  cid: number;
  summary: string;
  reason: string;
}

export type Decision =
  | { kind: "accept"; best: ScoredCandidate; margin: number }
  | {
      kind: "abstain";
      reason: "no-candidates" | "low-confidence" | "ambiguous" | "no-identity-evidence";
      best?: ScoredCandidate;
      margin?: number;
    };

export interface RankingResult {
  ranked: ScoredCandidate[];
  rejected: RejectedCandidate[];
  decision: Decision;
  considered: number;
}

const CLICKABLE = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "option"]);
const FILLABLE = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const SELECTABLE = new Set(["combobox", "listbox"]);

const ROLE_FAMILY: Record<string, string> = {
  button: "activate",
  link: "activate",
  menuitem: "activate",
  tab: "activate",
  textbox: "text",
  searchbox: "text",
  combobox: "choice",
  listbox: "choice",
  checkbox: "toggle",
  switch: "toggle",
  radio: "toggle",
};

/** Hard constraints: a candidate that fails these is never selected regardless of score. */
export function admissible(c: ElementFingerprint, action: ActionKind): string | null {
  if (!c.visible) return "not visible";
  if (!c.enabled && action !== "read" && action !== "assert") return "disabled";
  const role = c.role ?? "";
  if (action === "click" && !CLICKABLE.has(role)) return `role '${role || "none"}' is not clickable`;
  if (action === "fill" && !(FILLABLE.has(role) || c.tag === "textarea") ) return `role '${role || "none"}' is not fillable`;
  if (action === "fill" && c.tag === "select") return "select is not fillable";
  if (action === "select" && !(SELECTABLE.has(role) && c.tag === "select")) return "not a native select";
  return null;
}

function roleSimilarity(a: string | undefined, b: string | null): [number, string] {
  if (!a) return [0, "no target role"];
  if (!b) return [0, `candidate has no role (want ${a})`];
  if (a === b) return [1, `${b} = ${a}`];
  if (ROLE_FAMILY[a] && ROLE_FAMILY[a] === ROLE_FAMILY[b]) return [0.5, `${b} ~ ${a} (same family)`];
  return [0, `${b} ≠ ${a}`];
}

function stableSimilarity(t: TargetFingerprint, c: ElementFingerprint): [number, string] | null {
  const checks: [string, string | undefined, string | null][] = [
    ["testId", t.testId, c.testId],
    ["name", t.nameAttr, c.nameAttr],
    ["type", t.type, c.type],
    ["id", t.id, c.id],
  ];
  const present = checks.filter(([, want]) => want !== undefined && want !== "");
  if (present.length === 0) return null;
  // testId is the strongest stable signal: a match counts double.
  let num = 0;
  let den = 0;
  const parts: string[] = [];
  for (const [k, want, got] of present) {
    const w = k === "testId" ? 2 : 1;
    const ok = want === got;
    num += ok ? w : 0;
    den += w;
    parts.push(`${k}${ok ? "=" : "≠"}`);
  }
  return [num / den, parts.join(" ")];
}

export function scoreCandidate(
  target: TargetFingerprint,
  c: ElementFingerprint,
  policy: RankingPolicy = DEFAULT_RANKING,
): ScoredCandidate {
  const raw: { feature: Feature; sim: number; detail: string }[] = [];
  const W = policy.weights;
  const targetName = target.name ?? target.text;

  if (targetName) {
    const s = Math.max(textSimilarity(targetName, c.name), 0.9 * textSimilarity(targetName, c.text));
    raw.push({ feature: "name", sim: s, detail: `"${c.name}" vs "${targetName}"` });
  }
  if (policy.useSemanticFeatures) {
    if (target.role) {
      const [s, d] = roleSimilarity(target.role, c.role);
      raw.push({ feature: "role", sim: s, detail: d });
    }
    if (target.label) {
      raw.push({ feature: "label", sim: textSimilarity(target.label, c.label), detail: `"${c.label ?? ""}" vs "${target.label}"` });
    }
    if (policy.useContainer && (target.container || target.containerRole)) {
      const nameSim = target.container ? textSimilarity(target.container, c.container?.name) : 0;
      const roleSim = target.containerRole ? (target.containerRole === c.container?.role ? 1 : 0) : 0;
      const s = target.container && target.containerRole ? 0.75 * nameSim + 0.25 * roleSim : target.container ? nameSim : roleSim;
      raw.push({
        feature: "container",
        sim: s,
        detail: `${c.container ? `${c.container.role} "${c.container.name}"` : "no container"} vs ${target.containerRole ?? "?"} "${target.container ?? ""}"`,
      });
    }
    const st = stableSimilarity(target, c);
    if (st) raw.push({ feature: "stable", sim: st[0], detail: st[1] });
    if (target.tag || target.depth !== undefined) {
      const tagS = target.tag ? (target.tag === c.tag ? 1 : 0) : 0.5;
      const depthS = target.depth !== undefined ? 1 - Math.min(Math.abs(target.depth - c.depth), 5) / 5 : 0.5;
      raw.push({ feature: "structure", sim: 0.5 * tagS + 0.5 * depthS, detail: `tag ${c.tag}${target.tag ? (c.tag === target.tag ? "=" : "≠") : ""} depth ${c.depth}` });
    }
  }

  if (policy.useSemanticFeatures && policy.useContextFeatures) {
    if (target.nearbyText) raw.push({ feature: "neighbors", sim: textSimilarity(target.nearbyText, c.nearbyText), detail: `"${c.nearbyText}" vs "${target.nearbyText}"` });
    if (target.path) raw.push({ feature: "path", sim: pathSimilarity(target.path, c.path), detail: `${c.path} vs ${target.path}` });
  }

  const wsum = raw.reduce((a, r) => a + W[r.feature], 0);
  const contributions: Contribution[] = raw.map((r) => {
    const weight = wsum > 0 ? W[r.feature] / wsum : 0;
    return { feature: r.feature, similarity: r.sim, weight, contribution: r.sim * weight, detail: r.detail };
  });
  const score = contributions.reduce((a, x) => a + x.contribution, 0);
  return { cid: c.cid, fingerprint: c, score, contributions };
}

/**
 * Contextual constraints (hard filters, applied before scoring):
 *
 * 1. Modal scoping. When an aria-modal dialog is open, ARIA defines the rest
 *    of the page as inert, so elements outside it are not admissible.
 * 2. Container scoping. If the target names its container and a container
 *    with the same role and normalized name still exists among admissible
 *    candidates, only candidates inside it are ranked. If the container is
 *    gone, ranking falls back to the whole page.
 */
export function applyContextConstraints(
  target: TargetFingerprint,
  pool: ElementFingerprint[],
  reject: (c: ElementFingerprint, reason: string) => void,
): ElementFingerprint[] {
  let out = pool;
  if (out.some((c) => c.inModal === true)) {
    out = out.filter((c) => {
      if (c.inModal === false) reject(c, "outside the open modal dialog");
      return c.inModal !== false;
    });
  }
  if (target.container && target.containerRole) {
    const want = normalizeText(target.container);
    const same = (c: ElementFingerprint) => c.container?.role === target.containerRole && normalizeText(c.container?.name) === want;
    if (out.some(same)) {
      out = out.filter((c) => {
        if (!same(c)) reject(c, `outside target container ${target.containerRole} "${target.container}" (still present)`);
        return same(c);
      });
    }
  }
  return out;
}

/**
 * Role and container describe where an element is, not which element it is.
 * Accepting a candidate also requires at least one identifying signal:
 * name/text similarity ≥ 0.3, label similarity ≥ 0.5, or stable attributes ≥ 0.5.
 * (When the target has none of these features, context alone may decide.)
 */
export function hasIdentifyingEvidence(c: ScoredCandidate): boolean {
  const f = new Map(c.contributions.map((x) => [x.feature, x.similarity]));
  const identifying = (["name", "label", "stable"] as const).filter((k) => f.has(k));
  if (identifying.length === 0) return true;
  return (f.get("name") ?? 0) >= 0.3 || (f.get("label") ?? 0) >= 0.5 || (f.get("stable") ?? 0) >= 0.5;
}

/** 1 - (segment edit distance / longer length) over ancestor tag paths. */
export function pathSimilarity(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  const x = a.split("/"), y = b.split("/");
  const d: number[] = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const t = d[j]!;
      d[j] = x[i - 1] === y[j - 1] ? prev : Math.min(prev, d[j - 1]!, d[j]!) + 1;
      prev = t;
    }
  }
  return 1 - d[y.length]! / Math.max(x.length, y.length);
}

export function summarize(c: ElementFingerprint): string {
  return `<${c.tag}${c.id ? `#${c.id}` : ""}> ${c.role ?? "?"} "${normalizeText(c.name).slice(0, 40)}"`;
}

/**
 * Rank candidates against a target and decide whether to act.
 *
 * Complexity: O(n · L²) for n candidates with names capped at L characters
 * (edit distance dominates), plus O(n log n) for the sort.
 */
export function rankCandidates(
  target: TargetFingerprint,
  candidates: ElementFingerprint[],
  action: ActionKind,
  policy: RankingPolicy = DEFAULT_RANKING,
  minScoreOverride?: number,
): RankingResult {
  const rejected: RejectedCandidate[] = [];
  const reject = (c: ElementFingerprint, reason: string) => rejected.push({ cid: c.cid, summary: summarize(c), reason });
  let pool: ElementFingerprint[] = [];
  for (const c of candidates) {
    const why = admissible(c, action);
    if (why) reject(c, why);
    else pool.push(c);
  }
  if (policy.useContainer) pool = applyContextConstraints(target, pool, reject);
  const scored = pool.map((c) => scoreCandidate(target, c, policy));
  // Deterministic order: score desc, then document order (cid asc).
  scored.sort((a, b) => b.score - a.score || a.cid - b.cid);
  const minScore = minScoreOverride ?? policy.minScore;
  const [best, second] = scored;
  let decision: Decision;
  if (!best) decision = { kind: "abstain", reason: "no-candidates" };
  else {
    const margin = best.score - (second?.score ?? 0);
    if (best.score < minScore) decision = { kind: "abstain", reason: "low-confidence", best, margin };
    else if (policy.useSemanticFeatures && !hasIdentifyingEvidence(best)) decision = { kind: "abstain", reason: "no-identity-evidence", best, margin };
    else if (policy.useMargin && margin < policy.minMargin) decision = { kind: "abstain", reason: "ambiguous", best, margin };
    else decision = { kind: "accept", best, margin };
  }
  return { ranked: scored, rejected, decision, considered: candidates.length };
}
