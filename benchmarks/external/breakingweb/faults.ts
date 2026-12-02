/**
 * P0-B (modified benchmark): TraceBench-style DOM faults applied to
 * BreakingWeb pages with a Playwright init script. Same faults for every
 * strategy. BreakingWeb's server, tasks and evaluator are unchanged.
 *
 * redesign: element ids change (label[for] updated to match) and the target
 *           controls get new visible labels.
 * decoy:    ids change and a non-functional clone of each target control is
 *           inserted at the top of <main>. Clone clicks are counted.
 *
 * A MutationObserver re-applies the faults after the app re-renders.
 */
import type { BrowserContext } from "playwright";

/** A target: plain CSS, optionally filtered by exact text or by the label of its row. */
export interface Spec { css: string; text?: string; rowLabel?: string }
export interface Rename extends Spec { label: string; newText?: string }
export interface DomFaults {
  renames: Rename[];
  decoys: Spec[];
  swap?: { target: Spec; partner: Spec; rename: { label: string; newText: string } };
  /** ambiguous: relabel look-alike controls so that only their row distinguishes them. */
  ambiguous?: Rename[];
  /** delayed: detach the target when it first renders and re-attach it after ms. */
  delay?: { spec: Spec; ms: number };
}

/** Pre-registered in docs/external/PREREGISTRATION.md (amendment 2). */
export const P0B_FAULTS: Record<string, DomFaults> = {
  gmail_star_email: {
    renames: [{ css: 'button[aria-label="Star Project Update — Q1 Milestones"]', label: "Add star: Project Update — Q1 Milestones" }],
    decoys: [{ css: 'button[aria-label="Star Project Update — Q1 Milestones"]' }],
  },
  gmail_compose_new: {
    renames: [
      { css: 'button[aria-label="Compose a new message"]', label: "Write a message", newText: "New" },
      { css: 'form[aria-label="Compose"] button', text: "Send", label: "Send now", newText: "Send now" },
    ],
    decoys: [{ css: 'button[aria-label="Compose a new message"]' }],
  },
  reddit_switch_dark_mode: {
    renames: [{ css: 'button[aria-label="Save all settings"]', label: "Save changes", newText: "Save changes" }],
    decoys: [{ css: 'button[aria-label="Save all settings"]' }],
  },
  booking_change_phone: {
    renames: [
      { css: "main button", text: "Edit", rowLabel: "Phone", label: "Change", newText: "Change" },
      { css: "main button", text: "Save", label: "Save changes", newText: "Save changes" },
    ],
    decoys: [{ css: "main button", text: "Edit", rowLabel: "Phone" }],
  },
  booking_add_payment: {
    renames: [
      { css: "main button", text: "Add New", label: "Add card", newText: "Add card" },
      { css: "main button", text: "Add Payment Method", label: "Save card", newText: "Save card" },
    ],
    decoys: [{ css: "main button", text: "Add New" }],
  },
  rh_deposit_funds: {
    renames: [{ css: 'button[aria-label="Submit deposit"]', label: "Deposit funds", newText: "Deposit funds" }],
    decoys: [{ css: 'button[aria-label="Submit deposit"]' }],
  },
};

/** C1 confirmatory faults (pre-registration amendment 7). */
Object.assign(P0B_FAULTS, {
  reddit_clear_notifications: { renames: [{ css: 'button[aria-label="Mark all notifications as read"]', label: "Clear unread", newText: "Clear unread" }], decoys: [{ css: 'button[aria-label="Mark all notifications as read"]' }] },
  rh_mark_notifications_read: {
    renames: [{ css: 'button[aria-label="Mark all notifications as read"]', label: "Clear unread", newText: "Clear unread" }],
    decoys: [{ css: 'button[aria-label="Mark all notifications as read"]' }],
    swap: { target: { css: 'button[aria-label="Mark all notifications as read"]' }, partner: { css: 'button[aria-label="Manage price alerts"]' }, rename: { label: "Mark all as read", newText: "Mark all as read" } },
  },
  reddit_mark_messages_read: {
    renames: [{ css: 'button[aria-label="Mark all messages as read"]', label: "Clear unread", newText: "Clear unread" }],
    decoys: [{ css: 'button[aria-label="Mark all messages as read"]' }],
    swap: { target: { css: 'button[aria-label="Mark all messages as read"]' }, partner: { css: 'button[aria-label="Mark as read"]' }, rename: { label: "Mark all as read", newText: "Mark all as read" } },
  },
} satisfies Record<string, DomFaults>);

/** Adaptive-recovery held-out faults (pre-registration amendment 11). */
const CANCEL_MSFT = { css: 'button[aria-label="Cancel MSFT order"]' };
Object.assign(P0B_FAULTS, {
  rh_cancel_pending_order: {
    renames: [{ ...CANCEL_MSFT, label: "Withdraw MSFT order", newText: "Withdraw" }],
    decoys: [CANCEL_MSFT],
    swap: { target: CANCEL_MSFT, partner: { css: 'button[aria-label="Cancel AAPL order"]' }, rename: { label: "Cancel order", newText: "Cancel" } },
    ambiguous: [
      { ...CANCEL_MSFT, label: "Cancel order" },
      { css: 'button[aria-label="Cancel AAPL order"]', label: "Cancel order" },
      { css: 'button[aria-label="Cancel GOOGL order"]', label: "Cancel order" },
    ],
    delay: { spec: CANCEL_MSFT, ms: 1200 },
  },
  rh_enable_extended_hours: {
    renames: [{ css: 'button[aria-label="Save settings"]', label: "Apply changes", newText: "Apply changes" }],
    decoys: [{ css: 'button[aria-label="Save settings"]' }],
    delay: { spec: { css: 'button[aria-label="Save settings"]' }, ms: 1200 },
  },
} satisfies Record<string, DomFaults>);

/** Held-out faults (pre-registration amendment 4). */
Object.assign(P0B_FAULTS, {
  booking_change_language: { renames: [{ css: "main button", text: "Save Settings", label: "Apply settings", newText: "Apply settings" }], decoys: [{ css: "main button", text: "Save Settings" }] },
  booking_enable_2fa: { renames: [{ css: "main button", text: "Save Settings", label: "Apply settings", newText: "Apply settings" }], decoys: [{ css: "main button", text: "Save Settings" }] },
  booking_change_bed_preference: { renames: [{ css: "main button", text: "Save Preferences", label: "Update preferences", newText: "Update preferences" }], decoys: [{ css: "main button", text: "Save Preferences" }] },
  gmail_mark_all_read: { renames: [{ css: 'button[aria-label="Mark all as read"]', label: "Clear unread", newText: "Clear unread" }], decoys: [{ css: 'button[aria-label="Mark all as read"]' }] },
} satisfies Record<string, DomFaults>);

const SCRIPT = String.raw`
(cfg) => {
  const SUFFIX = "-r2";
  const rowOf = (el) => { const p = el.parentElement; return p && p.firstElementChild && p.firstElementChild !== el ? p.firstElementChild.textContent.trim() : ""; };
  const q = (s) => [...document.querySelectorAll(s.css)].filter((el) => !el.hasAttribute("data-decoy") && (!s.text || el.textContent.trim() === s.text) && (!s.rowLabel || rowOf(el).startsWith(s.rowLabel)));
  const apply = () => {
    if (cfg.mutateIds) for (const el of document.querySelectorAll("[id]")) {
      if (el.id.endsWith(SUFFIX) || el.id === "tp-decoys" || el.id === "root") continue;
      const old = el.id, neu = old + SUFFIX;
      for (const l of document.querySelectorAll('label[for="' + CSS.escape(old) + '"]')) l.htmlFor = neu;
      el.id = neu;
    }
    const renames = cfg.rename ? cfg.faults.renames : cfg.ambiguous ? (cfg.faults.ambiguous || []) : [];
    renames.forEach((r, k) => { for (const el of q(r)) {
      // ambiguous: every look-alike other than the first spec (the target) counts as a wrong control.
      if (cfg.ambiguous && k > 0 && !el.hasAttribute("data-tp-wrong")) { el.setAttribute("data-tp-wrong", "1"); el.addEventListener("click", () => { if (window.__tpDecoy) window.__tpDecoy(); }, true); }
      if (el.getAttribute("aria-label") !== r.label) el.setAttribute("aria-label", r.label);
      // Change the existing text node in place, so React keeps its node references.
      if (r.newText && el.childNodes.length === 1 && el.firstChild.nodeType === 3 && el.firstChild.nodeValue.trim() !== r.newText) el.firstChild.nodeValue = r.newText;
    } });
    if (cfg.decoy) {
      const main = document.querySelector("main") || document.body;
      let box = document.getElementById("tp-decoys");
      window.__tpMade = window.__tpMade || {};
      cfg.faults.decoys.forEach((s, k) => { for (const el of q(s)) {
        if (window.__tpMade[k] && document.querySelector('[data-decoy="' + k + '"]')) continue;
        if (!box) { box = document.createElement("section"); box.id = "tp-decoys"; box.setAttribute("aria-label", "Suggested actions"); main.prepend(box); }
        const c = el.cloneNode(true);
        c.removeAttribute("id"); c.setAttribute("data-decoy", String(k)); c.disabled = false;
        c.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (window.__tpDecoy) window.__tpDecoy(); }, true);
        box.appendChild(c); window.__tpMade[k] = true;
      } });
    }
  };
  // swap: exchange the DOM positions of target and partner once per rendered pair, then relabel the target.
  const swap = () => {
    const sw = cfg.swap && cfg.faults.swap;
    if (!sw) return;
    const t = q(sw.target)[0] || document.querySelector('[data-swap="target"]'), p = q(sw.partner)[0];
    if (!t || !p || t.hasAttribute("data-swap")) return;
    const mark = document.createComment("swap");
    t.replaceWith(mark); p.replaceWith(t); mark.replaceWith(p);
    t.setAttribute("data-swap", "target"); p.setAttribute("data-swap", "partner");
    t.setAttribute("aria-label", sw.rename.label);
    if (t.childNodes.length === 1 && t.firstChild.nodeType === 3) t.firstChild.nodeValue = sw.rename.newText;
    p.addEventListener("click", () => { if (window.__tpDecoy) window.__tpDecoy(); }, true);
  };
  // delayed: the first time the target renders, take it out and put it back after ms.
  const delay = () => {
    const d = cfg.delayed && cfg.faults.delay;
    if (!d) return;
    for (const el of q(d.spec)) {
      if (el.hasAttribute("data-delayed")) continue;
      el.setAttribute("data-delayed", "1");
      const mark = document.createComment("delayed");
      el.replaceWith(mark);
      setTimeout(() => { if (mark.parentNode) mark.replaceWith(el); }, d.ms);
    }
  };
  const start = () => { apply(); swap(); delay(); new MutationObserver(() => { apply(); swap(); delay(); }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["id", "aria-label"] }); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
}`;

export type Condition = "clean" | "redesign" | "decoy" | "swap" | "ambiguous" | "delayed";

/** Install the faults for one condition on a browser context. Returns a counter of decoy clicks. */
export async function installDomFaults(ctx: BrowserContext, task: string, condition: Condition): Promise<{ decoyClicks: () => number }> {
  let clicks = 0;
  await ctx.exposeBinding("__tpDecoy", () => {
    clicks++;
  });
  if (condition !== "clean") {
    const cfg = { faults: P0B_FAULTS[task], mutateIds: true, rename: condition === "redesign", decoy: condition === "decoy", swap: condition === "swap", ambiguous: condition === "ambiguous", delayed: condition === "delayed" };
    await ctx.addInitScript(`(${SCRIPT})(${JSON.stringify(cfg)})`);
  }
  return { decoyClicks: () => clicks };
}
