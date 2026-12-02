/**
 * Deterministic fault model for the fixture site.
 *
 * Faults are composable (`?fault=id-mutation,text-change`) and every random
 * choice comes from a seeded PRNG, so a (fault, seed) pair always renders the
 * same page.
 */
export const FAULTS = [
  "id-mutation", // element ids get random suffixes (CSS #id selectors break)
  "text-change", // visible button copy changes ("Search" -> "Find")
  "dom-reorder", // sibling order shuffled
  "delayed-render", // target control appears 0.6-1.5 s after load
  "duplicate-buttons", // two indistinguishable targets in the same container
  "component-replacement", // target is re-rendered with a new node + id after the first input
  "similar-decoy", // target renamed AND a lexically closer decoy appears elsewhere
  "ghost-submit", // server commits the write, client shows a failure
  "network-interruption", // first write request fails at the network layer
  "navigation-divergence", // search lands on an interstitial instead of results
] as const;

export type Fault = (typeof FAULTS)[number];

export function parseFaults(raw: unknown): Set<Fault> {
  const out = new Set<Fault>();
  if (typeof raw !== "string" || raw === "" || raw === "none") return out;
  for (const part of raw.split(",")) {
    const f = part.trim() as Fault;
    if (!(FAULTS as readonly string[]).includes(f)) throw new Error(`Unknown fault: ${part}`);
    out.add(f);
  }
  return out;
}

/** mulberry32: small, fast, well-distributed 32-bit seeded PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FaultCtx {
  faults: Set<Fault>;
  seed: number;
  rand: () => number;
  has(f: Fault): boolean;
  /** id for an element; mutated under id-mutation. */
  id(base: string): string;
  /** copy for an element; changed under text-change. */
  text(original: string, changed: string): string;
  shuffle<T>(xs: T[]): T[];
}

export function faultCtx(faults: Set<Fault>, seed: number): FaultCtx {
  const rand = rng(seed);
  const suffixes = new Map<string, string>();
  return {
    faults,
    seed,
    rand,
    has: (f) => faults.has(f),
    id(base) {
      if (!faults.has("id-mutation")) return base;
      let s = suffixes.get(base);
      if (!s) {
        s = Math.floor(rand() * 36 ** 5).toString(36).padStart(5, "0");
        suffixes.set(base, s);
      }
      return `${base.split("-")[0]}-${s}`;
    },
    text(original, changed) {
      return faults.has("text-change") ? changed : original;
    },
    shuffle(xs) {
      if (!faults.has("dom-reorder")) return xs;
      const a = [...xs];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
      // Guarantee an actual reorder for a deterministic demo.
      if (a.every((x, i) => x === xs[i]) && a.length > 1) a.reverse();
      return a;
    },
  };
}

/** Named fault conditions. The first fault is the one a task must support for the condition to apply. */
export const CONDITIONS: Record<string, string> = {
  clean: "",
  redesign: "text-change,id-mutation",
  "id-mutation": "id-mutation",
  reorder: "dom-reorder,id-mutation",
  delayed: "delayed-render",
  replacement: "component-replacement",
  decoy: "similar-decoy,id-mutation",
  duplicate: "duplicate-buttons,id-mutation",
  "ghost-submit": "ghost-submit",
  network: "network-interruption",
  "nav-divergence": "navigation-divergence",
};

/** A condition applies to a task when the task's pages can express its primary (first) fault. */
export function conditionApplies(taskFaults: readonly string[], condition: string): boolean {
  if (condition === "clean") return true;
  const primary = CONDITIONS[condition]?.split(",")[0];
  return primary !== undefined && taskFaults.includes(primary);
}

