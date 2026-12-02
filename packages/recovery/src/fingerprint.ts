import type { Locator, Page } from "playwright";

/** Semantic + structural description of one DOM element, captured in-page. */
export interface ElementFingerprint {
  /** Ephemeral handle written to the element as data-tp-cid during a snapshot. */
  cid: number;
  tag: string;
  role: string | null;
  name: string;
  text: string;
  label: string | null;
  testId: string | null;
  id: string | null;
  nameAttr: string | null;
  type: string | null;
  aria: Record<string, string>;
  container: { role: string; name: string } | null;
  nearbyText: string;
  depth: number;
  siblingIndex: number;
  visible: boolean;
  enabled: boolean;
  /** true/false when an aria-modal dialog is open (inside it or not); null when no modal is open. */
  inModal: boolean | null;
  /** Up to 6 ancestor tags (with explicit roles), outermost first. IDs and indices excluded. */
  path: string;
}

/** What we believe the intended element looks like. Every field is optional. */
export interface TargetFingerprint {
  tag?: string | undefined;
  role?: string | undefined;
  name?: string | undefined;
  text?: string | undefined;
  label?: string | undefined;
  testId?: string | undefined;
  id?: string | undefined;
  nameAttr?: string | undefined;
  type?: string | undefined;
  container?: string | undefined;
  containerRole?: string | undefined;
  nearbyText?: string | undefined;
  depth?: number | undefined;
  path?: string | undefined;
}

export interface SnapshotOptions {
  /** Hard cap on elements visited by the TreeWalker. */
  maxNodes: number;
  /** Hard cap on candidate fingerprints returned. */
  maxCandidates: number;
}

export interface Snapshot {
  candidates: ElementFingerprint[];
  visitedNodes: number;
  truncated: boolean;
  /** Elements skipped because they live in iframes or open shadow roots (not traversed). */
  skippedFrames: number;
  skippedShadowRoots: number;
}

export const DEFAULT_SNAPSHOT: SnapshotOptions = { maxNodes: 5000, maxCandidates: 400 };

/**
 * In-page script. Kept as a plain string so bundler helpers (e.g. esbuild's
 * __name) never leak into the page context. Accessible-name computation is
 * an approximation of the WAI-ARIA accname algorithm covering
 * aria-labelledby, aria-label, <label>, value/placeholder/title and text
 * content; see docs/LIMITATIONS.md.
 */
const IN_PAGE = String.raw`
(opts) => {
  const MODE = opts.mode;
  const clean = (s, n) => (s || "").replace(/\s+/g, " ").trim().slice(0, n || 120);
  const IMPLICIT = (el) => {
    const t = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (t === "button") return "button";
    if (t === "a" && el.hasAttribute("href")) return "link";
    if (t === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (t === "textarea") return "textbox";
    if (t === "input") {
      if (["submit", "button", "reset", "image"].includes(type)) return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (type === "range") return "slider";
      if (type === "hidden") return null;
      return "textbox";
    }
    if (t === "dialog") return "dialog";
    if (t === "form") return "form";
    if (t === "nav") return "navigation";
    if (t === "main") return "main";
    if (t === "header") return "banner";
    if (t === "aside") return "complementary";
    if (t === "section") return "region";
    if (t === "fieldset") return "group";
    return null;
  };
  const roleOf = (el) => (el.getAttribute("role") || "").split(" ")[0] || IMPLICIT(el);
  const byIds = (ids) => clean(ids.split(/\s+/).map((i) => document.getElementById(i)).filter(Boolean).map((e) => e.textContent).join(" "));
  const labelOf = (el) => {
    if (el.labels && el.labels.length) return clean(Array.from(el.labels).map((l) => l.textContent).join(" "));
    return null;
  };
  const nameOf = (el) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const n = byIds(lb); if (n) return n; }
    const al = el.getAttribute("aria-label");
    if (al && al.trim()) return clean(al);
    const t = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (t === "input" && ["submit", "button", "reset"].includes(type)) return clean(el.value || type);
    const lab = labelOf(el);
    if (lab) return lab;
    if (["input", "textarea"].includes(t)) return clean(el.getAttribute("placeholder") || el.getAttribute("title") || "");
    if (t === "select") return clean(el.getAttribute("title") || "");
    return clean(el.innerText || el.textContent || el.getAttribute("title") || "");
  };
  const LANDMARK = new Set(["dialog", "alertdialog", "form", "search", "region", "navigation", "main", "banner", "complementary", "group", "tabpanel", "menu"]);
  const containerOf = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const r = roleOf(p);
      if (r && LANDMARK.has(r)) {
        let n = "";
        const lb = p.getAttribute("aria-labelledby");
        if (lb) n = byIds(lb);
        if (!n) n = clean(p.getAttribute("aria-label") || "");
        if (!n) { const lg = p.querySelector(":scope > legend"); if (lg) n = clean(lg.textContent); }
        if (!n) { const h = p.querySelector("h1,h2,h3,h4,h5,h6"); if (h) n = clean(h.textContent); }
        return { role: r, name: n };
      }
    }
    return null;
  };
  const visible = (el) => {
    if (el.closest("[hidden],[aria-hidden=true]")) return false;
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const enabled = (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true" && !el.closest("fieldset[disabled]");
  const nearby = (el) => {
    let s = el.previousElementSibling;
    for (let i = 0; s && i < 3; i++, s = s.previousElementSibling) { const tx = clean(s.textContent, 60); if (tx) return tx; }
    return clean(el.parentElement ? el.parentElement.firstChild && el.parentElement.firstChild.textContent : "", 60);
  };
  const INTERACTIVE = new Set(["button", "link", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "switch", "tab", "menuitem", "option", "slider", "spinbutton"]);
  const ARIA_KEYS = ["aria-expanded", "aria-pressed", "aria-checked", "aria-selected", "aria-haspopup", "aria-controls"];
  const pathOf = (el) => { const a = []; for (let p = el.parentElement, i = 0; p && i < 6; p = p.parentElement, i++) { const r = p.getAttribute("role"); a.unshift(p.tagName.toLowerCase() + (r ? "[" + r + "]" : "")); } return a.join("/"); };
  const depthOf = (el) => { let d = 0; for (let p = el.parentElement; p; p = p.parentElement) d++; return d; };
  const modal = Array.from(document.querySelectorAll('[role=dialog][aria-modal=true],[role=alertdialog][aria-modal=true],dialog[open]')).find((d) => visible(d)) || null;
  const fp = (el, cid) => {
    const aria = {};
    for (const k of ARIA_KEYS) { const v = el.getAttribute(k); if (v !== null) aria[k] = v; }
    return {
      cid,
      tag: el.tagName.toLowerCase(),
      role: roleOf(el),
      name: nameOf(el),
      text: clean(el.innerText || el.textContent, 80),
      label: labelOf(el),
      testId: el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa") || el.getAttribute("data-cy"),
      id: el.id || null,
      nameAttr: el.getAttribute("name"),
      type: el.getAttribute("type"),
      aria,
      container: containerOf(el),
      nearbyText: nearby(el),
      depth: depthOf(el),
      siblingIndex: el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) : 0,
      visible: visible(el),
      enabled: enabled(el),
      inModal: modal ? modal.contains(el) : null,
      path: pathOf(el),
    };
  };

  if (MODE === "one") {
    const el = document.querySelector("[data-tp-probe]");
    if (!el) return null;
    el.removeAttribute("data-tp-probe");
    return fp(el, -1);
  }

  document.querySelectorAll("[data-tp-cid]").forEach((e) => e.removeAttribute("data-tp-cid"));
  const out = [];
  let visited = 0, frames = 0, shadows = 0, cid = 0, truncated = false;
  const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let n = w.currentNode; n; n = w.nextNode()) {
    if (++visited > opts.maxNodes) { truncated = true; break; }
    const el = n;
    const t = el.tagName.toLowerCase();
    if (t === "iframe" || t === "frame") { frames++; continue; }
    if (el.shadowRoot) shadows++;
    const r = roleOf(el);
    const isInteractive = (r && INTERACTIVE.has(r)) || el.isContentEditable;
    if (!isInteractive) continue;
    if (out.length >= opts.maxCandidates) { truncated = true; break; }
    el.setAttribute("data-tp-cid", String(++cid));
    out.push(fp(el, cid));
  }
  return { candidates: out, visitedNodes: Math.min(visited, opts.maxNodes), truncated, skippedFrames: frames, skippedShadowRoots: shadows };
}`;

/** Capture fingerprints of all interactive elements in the main frame, bounded by opts. */
export async function snapshotCandidates(page: Page, opts: SnapshotOptions = DEFAULT_SNAPSHOT): Promise<Snapshot> {
  return (await page.evaluate(`(${IN_PAGE})(${JSON.stringify({ ...opts, mode: "all" })})`)) as Snapshot;
}

/** Fingerprint the single element a locator resolves to. */
export async function fingerprintLocator(page: Page, locator: Locator): Promise<ElementFingerprint | null> {
  await locator.evaluate((el) => el.setAttribute("data-tp-probe", "1"));
  return (await page.evaluate(`(${IN_PAGE})(${JSON.stringify({ mode: "one" })})`)) as ElementFingerprint | null;
}

/** Locator for a candidate captured by the most recent snapshot. */
export function candidateLocator(page: Page, cid: number): Locator {
  return page.locator(`[data-tp-cid="${cid}"]`);
}

/** Project a captured fingerprint into a target description (used for learned identities). */
export function toTarget(fp: ElementFingerprint): TargetFingerprint {
  return {
    tag: fp.tag,
    role: fp.role ?? undefined,
    name: fp.name || undefined,
    text: fp.text || undefined,
    label: fp.label ?? undefined,
    testId: fp.testId ?? undefined,
    id: fp.id ?? undefined,
    nameAttr: fp.nameAttr ?? undefined,
    type: fp.type ?? undefined,
    container: fp.container?.name || undefined,
    containerRole: fp.container?.role,
    nearbyText: fp.nearbyText || undefined,
    depth: fp.depth,
    path: fp.path || undefined,
  };
}
