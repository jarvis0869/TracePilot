/**
 * Clean-room TypeScript port of the Similo web-element localization
 * algorithm (Nass, Alégroth, Feldt, Leotta, Ricca; "Similarity-based web
 * element localization for robust test automation", ACM TOSEM 2023).
 * Attributes, weights and similarity functions follow the reference
 * implementation at github.com/michelnass/Similo2, commit 743ddede
 * (WidgetLocator.java, javascript.js). That repository has no license file,
 * so no code is copied; this is a reimplementation for comparison only.
 *
 * Similo always returns the highest-scoring candidate. It has no abstention.
 */
import type { Locator, Page } from "playwright";

export type SimiloAttrs = Record<string, string | undefined> & { x?: string; y?: string; w?: string; h?: string };

const LOCATORS = ["tag", "class", "name", "id", "href", "alt", "xpath", "idxpath", "is_button", "location", "area", "shape", "visible_text", "neighbor_text"] as const;
const WEIGHTS = [1.5, 0.5, 1.5, 1.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1.5, 1.5];
// 0 equal, 1 string (Levenshtein), 2 integer, 3 2-D distance, 4 neighbor words
const FUNCTION = [0, 1, 0, 0, 1, 1, 1, 1, 0, 3, 2, 2, 1, 4];

/** In-page extraction, mirroring the reference elementsToExtract, visibility rule and xpath helpers. */
const EXTRACT = String.raw`
(mark) => {
  const sel = "input,textarea,button,select,a,h1,h2,h3,h4,h5,li,span,div,p,th,tr,td,label,svg";
  const idx = (sib, name) => sib ? idx(sib.previousElementSibling, name || sib.localName) + (sib.localName == name) : 1;
  const xp = (el, useId) => { const segs = (e) => !e || e.nodeType !== 1 ? [""] : useId && e.id && document.getElementById(e.id) === e ? ["//*[@id='" + e.id + "']"] : [...segs(e.parentNode), e instanceof HTMLElement ? e.localName + "[" + idx(e) + "]" : "*[local-name() = \"" + e.localName + "\"][" + idx(e) + "]"]; return segs(el).join("/"); };
  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (getComputedStyle(el).visibility === "hidden" || r.height == 0) continue;
    el.setAttribute("data-similo", String(i));
    out.push({ i: i++, tag: el.tagName, class: typeof el.className === "string" ? el.className : "", type: el.type, name: el.getAttribute("name"), id: el.id, value: el.value, href: el.href, text: el.textContent, placeholder: el.placeholder, title: el.title, alt: el.alt,
      x: Math.round(r.left), y: Math.round(r.top + window.scrollY), w: Math.round(r.width), h: Math.round(r.height), xpath: xp(el, false), idxpath: xp(el, true), marked: mark ? el.hasAttribute(mark) : false });
  }
  return out;
}`;

interface Raw { i: number; tag: string; class: string; type?: string; name?: string | null; id: string; value?: string; href?: string; text?: string | null; placeholder?: string; title?: string; alt?: string; x: number; y: number; w: number; h: number; xpath: string; idxpath: string; marked: boolean }

const low = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : String(v).trim().toLowerCase() || undefined);
const validText = (t?: string | null) => (t && t.trim().length >= 3 && t.trim().length <= 50 ? t.trim() : undefined);

function toAttrs(r: Raw): SimiloAttrs {
  const isButton = r.tag === "BUTTON" || (r.tag === "A" && r.class.includes("btn")) || (r.tag === "INPUT" && /^(button|submit|reset)$/i.test(r.type ?? ""));
  const visible = validText(r.text) ?? (r.value?.trim() || undefined) ?? (r.placeholder?.trim() || undefined);
  return {
    tag: low(r.tag), class: low(r.class), name: low(r.name), id: low(r.id), href: low(r.href), alt: low(r.alt), xpath: low(r.xpath), idxpath: low(r.idxpath),
    is_button: isButton ? "yes" : "no", location: `${r.x},${r.y}`, x: String(r.x), y: String(r.y), w: String(r.w), h: String(r.h),
    area: String(r.w * r.h), shape: r.h ? String(Math.floor((r.w * 100) / r.h)) : undefined, visible_text: low(visible),
  };
}

/** neighbor_text: unique words of nearby small elements (rectangle grown by 50 px), as in the reference. */
function addNeighbors(all: SimiloAttrs[]): void {
  const R = all.map((a) => ({ x: +a.x!, y: +a.y!, w: +a.w!, h: +a.h! }));
  all.forEach((a, k) => {
    const r = R[k]!;
    if (r.h > 100 || r.w > 600) return;
    const big = { x: r.x - 50, y: r.y - 50, w: r.w + 100, h: r.h + 100 };
    const words: string[] = [];
    all.forEach((b, j) => {
      const q = R[j]!;
      if (j === k || q.h > 100) return;
      const hit = q.x < big.x + big.w && q.x + q.w > big.x && q.y < big.y + big.h && q.y + q.h > big.y;
      if (hit && b.visible_text) for (const w of b.visible_text.split(/\s+/)) if (!words.includes(w)) words.push(w);
    });
    if (words.length) a.neighbor_text = words.join(" ");
  });
}

const strip = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");
function lev(a: string, b: string): number {
  const c = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = c[0]!;
    c[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = c[j]!;
      c[j] = a[i - 1] === b[j - 1] ? prev : Math.min(prev, c[j - 1]!, c[j]!) + 1;
      prev = t;
    }
  }
  return c[b.length]!;
}
function stringSim(s1: string, s2: string): number {
  if (!s1.length || !s2.length) return 0;
  if (s1 === s2) return 100;
  if (s1.length < s2.length) [s1, s2] = [s2, s1];
  return Math.trunc(((s1.length - lev(strip(s1), strip(s2))) * 100) / s1.length);
}
function intSim(a: number, b: number): number {
  const max = Math.max(a, b);
  return max === 0 ? 0 : Math.trunc(((max - Math.abs(a - b)) * 100) / max);
}
function containsWord(w: string, words: string[]): boolean {
  return words.some((x) => (w.length < x.length && (x.startsWith(w) || x.endsWith(w))) || (x.length < w.length && (w.startsWith(x) || w.endsWith(x))) || x === w);
}
function neighborSim(t1: string, t2: string): number {
  if (!t1.length || !t2.length) return 0;
  const w1 = t1.split(/\s+/), w2 = t2.split(/\s+/);
  const wordCount = Math.max(t1.length - w1.length + 1, t2.length - w2.length + 1);
  let exists = 0;
  for (const w of w1) if (containsWord(w, w2)) exists += w.length;
  return Math.min(Math.trunc((exists * 100) / wordCount), 100);
}

export function similoScore(t: SimiloAttrs, c: SimiloAttrs): number {
  let score = 0;
  LOCATORS.forEach((k, i) => {
    const a = t[k], b = c[k];
    if (a === undefined || b === undefined) return;
    let s = 0;
    switch (FUNCTION[i]) {
      case 1: s = stringSim(a, b) / 100; break;
      case 2: s = intSim(+a, +b) / 100; break;
      case 3: { const d = Math.trunc(Math.hypot(+t.x! - +c.x!, +t.y! - +c.y!)); s = Math.max(100 - d, 0) / 100; break; }
      case 4: s = neighborSim(a, b) / 100; break;
      default: s = a === b ? 1 : 0;
    }
    score += s * WEIGHTS[i]!;
  });
  return score;
}

async function extract(page: Page, mark?: string): Promise<{ raw: Raw[]; attrs: SimiloAttrs[] }> {
  const raw = (await page.evaluate(`(${EXTRACT})(${JSON.stringify(mark ?? null)})`)) as Raw[];
  const attrs = raw.map(toAttrs);
  addNeighbors(attrs);
  return { raw, attrs };
}

/** Capture the Similo attributes of the element a locator points to (done once on the clean page). */
export async function captureSimilo(page: Page, loc: Locator): Promise<SimiloAttrs | null> {
  await loc.first().evaluate((el) => el.setAttribute("data-similo-target", "1"));
  const { raw, attrs } = await extract(page, "data-similo-target");
  await loc.first().evaluate((el) => el.removeAttribute("data-similo-target")).catch(() => undefined);
  const k = raw.findIndex((r) => r.marked);
  return k >= 0 ? attrs[k]! : null;
}

/** Locate the best match for a captured target on the current page. */
export async function similoLocate(page: Page, target: SimiloAttrs): Promise<{ locator: Locator; score: number; candidates: number } | null> {
  const { raw, attrs } = await extract(page);
  let best = -1, bestScore = 0;
  attrs.forEach((a, k) => {
    const s = similoScore(target, a);
    if (s > bestScore) [best, bestScore] = [k, s];
  });
  if (best < 0) return null;
  return { locator: page.locator(`[data-similo="${raw[best]!.i}"]`), score: Math.round(bestScore * 1000) / 1000, candidates: attrs.length };
}
