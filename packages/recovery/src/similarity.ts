/**
 * String similarity primitives. All return values in [0, 1].
 * These are heuristics; they are not probabilities.
 */

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeText(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\-]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(s: string | null | undefined): Set<string> {
  const n = normalizeText(s);
  return new Set(n ? n.split(" ") : []);
}

/** Token-set Jaccard: |A ∩ B| / |A ∪ B|. Two empty strings are treated as no evidence (0). */
export function jaccard(a: string | null | undefined, b: string | null | undefined): number {
  const A = tokens(a);
  const B = tokens(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Soft token Jaccard: tokens also match when one is a prefix of the other
 * and the shorter has at least 4 characters ("deploy" ~ "deployment",
 * "setting" ~ "settings"). A cheap stand-in for stemming; greedy one-to-one
 * matching keeps it a valid set-overlap measure in [0,1].
 */
export function softJaccard(a: string | null | undefined, b: string | null | undefined): number {
  const A = [...tokens(a)];
  const B = [...tokens(b)];
  if (A.length === 0 || B.length === 0) return 0;
  const used = new Set<number>();
  let inter = 0;
  for (const x of A) {
    let hit = B.findIndex((y, j) => !used.has(j) && y === x);
    if (hit < 0)
      hit = B.findIndex((y, j) => {
        if (used.has(j)) return false;
        const [s, l] = x.length <= y.length ? [x, y] : [y, x];
        return s.length >= 4 && l.startsWith(s);
      });
    if (hit >= 0) {
      used.add(hit);
      inter++;
    }
  }
  return inter / (A.length + B.length - inter);
}

/** Levenshtein distance, O(n·m) time, O(min(n,m)) memory. Inputs are capped to keep worst case bounded. */
export function levenshtein(a: string, b: string, cap = 128): number {
  a = a.slice(0, cap);
  b = b.slice(0, cap);
  if (a === b) return 0;
  if (a.length < b.length) [a, b] = [b, a];
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length]!;
}

/** 1 - lev(a,b)/max(|a|,|b|) on normalized strings. */
export function editSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  const m = Math.max(x.length, y.length);
  return 1 - levenshtein(x, y) / m;
}

/**
 * Combined text similarity: mean of soft token Jaccard (robust to reordering and
 * extra words) and normalized edit similarity (robust to small spelling
 * changes). Exact normalized match short-circuits to 1.
 */
export function textSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return 0.5 * softJaccard(x, y) + 0.5 * editSimilarity(x, y);
}
