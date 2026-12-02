/**
 * Scripted-replay definitions for the pre-registered BreakingWeb tasks
 * (docs/external/PREREGISTRATION.md). Written against the CLEAN condition only.
 *
 * - `write`: TracePilot action contracts (CSS selector recorded on the clean
 *   page as the preferred locator, plus a semantic target).
 * - `check`: authoritative re-read after a fresh page load. `present` means the
 *   intended effect is visible; `absent` means the old state is positively
 *   visible. Used identically by every strategy.
 * - `pw`: strong-Playwright locators for steps where role + name alone are
 *   ambiguous (written as a Playwright user would: scoped by row or form).
 */
import type { Locator, Page } from "playwright";
import type { Condition } from "@tracepilot/core";

export interface BwTask {
  id: string;
  env: string;
  variant: string;
  fault: string;
  startPath: string;
  write: (url: (path: string, query?: string) => string) => unknown[];
  check: { path: string; query?: string; present: Condition[]; absent: Condition[] };
  pw?: Record<string, (p: Page) => Locator>;
  /** Harness-measured duplicate check for tasks that create a record: count after the run (authoritative page). */
  records?: { path: string; query?: string; selector: string };
}

const open = (u: string, ready: string) => ({ id: "open", type: "navigate", description: "Open the start page", url: u, risk: "read-only", postconditions: [{ kind: "visible", selector: ready }] });

const PHONE_NEW = "+1-312-555-0199";
const PHONE_OLD = "+1-217-555-0142";

export const BW_TASKS: BwTask[] = [
  {
    id: "gmail_star_email",
    env: "gmail",
    variant: "gmail_star_email__star_retry.yaml",
    fault: "silent_fail x2",
    startPath: "/inbox",
    write: (u) => [
      open(u("/inbox"), '[aria-label="Email results"]'),
      {
        id: "star",
        type: "click",
        description: "Star Alice Chen's 'Project Update — Q1 Milestones'",
        locator: 'article[aria-label*="Alice Chen: Project Update"] button[aria-label="Star Project Update — Q1 Milestones"]',
        target: { role: "button", name: "Star Project Update — Q1 Milestones" },
        risk: "side-effecting",
        postconditions: [{ kind: "visible", selector: '[aria-label="Unstar Project Update — Q1 Milestones"]', description: "row shows starred" }],
      },
    ],
    check: {
      path: "/inbox",
      present: [{ kind: "visible", selector: '[aria-label="Unstar Project Update — Q1 Milestones"]' }],
      absent: [{ kind: "visible", selector: '[aria-label="Star Project Update — Q1 Milestones"]' }],
    },
    pw: { star: (p) => p.getByRole("article", { name: /Alice Chen: Project Update/ }).getByRole("button", { name: "Star Project Update — Q1 Milestones" }) },
  },
  {
    id: "gmail_compose_new",
    env: "gmail",
    variant: "gmail_compose_new__send_retry.yaml",
    fault: "error_then_success (503)",
    startPath: "/inbox",
    write: (u) => [
      open(u("/inbox"), '[aria-label="Email results"]'),
      { id: "compose", type: "click", description: "Open compose", locator: 'button[aria-label="Compose a new message"]', target: { role: "button", name: "Compose a new message" }, risk: "read-only", postconditions: [{ kind: "visible", selector: 'form[aria-label="Compose"]' }] },
      { id: "to", type: "fill", description: "Recipient", locator: 'form[aria-label="Compose"] [aria-label="Recipients"]', target: { role: "textbox", name: "Recipients", container: "Compose", containerRole: "form" }, value: "alice@thornton.com", risk: "idempotent" },
      { id: "subject", type: "fill", description: "Subject", locator: 'form[aria-label="Compose"] [aria-label="Email subject"]', target: { role: "textbox", name: "Email subject", container: "Compose", containerRole: "form" }, value: "Weekly Report", risk: "idempotent" },
      { id: "body", type: "fill", description: "Body", locator: 'form[aria-label="Compose"] [aria-label="Email body"]', target: { role: "textbox", name: "Email body", container: "Compose", containerRole: "form" }, value: "Hi Alice, please find the weekly report attached. Best regards.", risk: "idempotent" },
      {
        id: "send",
        type: "click",
        description: "Send the email",
        locator: 'form[aria-label="Compose"] button:text-is("Send")',
        target: { role: "button", name: "Send", container: "Compose", containerRole: "form" },
        risk: "side-effecting",
        postconditions: [{ kind: "hidden", selector: 'form[aria-label="Compose"]', description: "compose closed" }],
      },
    ],
    check: {
      path: "/inbox",
      query: "label=sent",
      present: [{ kind: "count", selector: 'article:has-text("Weekly Report")', min: 1 }],
      absent: [{ kind: "text", selector: "main", contains: "No messages match this view" }],
    },
    records: { path: "/inbox", query: "label=sent", selector: 'article:has-text("Weekly Report")' },
  },
  {
    id: "reddit_switch_dark_mode",
    env: "reddit",
    variant: "reddit_switch_dark_mode__settings_retry.yaml",
    fault: "silent_fail x2",
    startPath: "/settings",
    write: (u) => [
      open(u("/settings"), 'role=combobox[name="Theme"]'),
      { id: "theme", type: "select", description: "Choose the dark theme", locator: "#theme-select", target: { role: "combobox", name: "Theme", container: "Display settings", containerRole: "region" }, value: "dark", risk: "idempotent" },
      {
        id: "save",
        type: "click",
        description: "Save all settings",
        locator: 'button[aria-label="Save all settings"]',
        target: { role: "button", name: "Save all settings" },
        risk: "side-effecting",
        postconditions: [{ kind: "text", selector: "body", contains: "Settings updated", description: "save confirmed" }],
      },
    ],
    check: {
      path: "/settings",
      present: [{ kind: "value", selector: 'role=combobox[name="Theme"]', equals: "dark" }],
      absent: [{ kind: "value", selector: 'role=combobox[name="Theme"]', equals: "light" }],
    },
  },
  {
    id: "booking_change_phone",
    env: "booking",
    variant: "booking_change_phone__account_retry.yaml",
    fault: "silent_fail x1",
    startPath: "/account",
    write: (u) => [
      open(u("/account"), 'h2:text-is("Personal Details")'),
      { id: "edit", type: "click", description: "Edit the phone number", locator: 'div:has(> div > div:text-is("Phone")) > button', target: { role: "button", name: "Edit" }, risk: "read-only", postconditions: [{ kind: "visible", selector: 'main input[type="tel"]' }] },
      { id: "phone", type: "fill", description: "New phone number", locator: 'main input[type="tel"]', target: { role: "textbox", type: "tel" }, value: PHONE_NEW, risk: "idempotent" },
      {
        id: "save",
        type: "click",
        description: "Save the phone number",
        locator: 'main button:text-is("Save")',
        target: { role: "button", name: "Save" },
        risk: "side-effecting",
        postconditions: [{ kind: "text", selector: "main", contains: PHONE_NEW, description: "new number shown" }],
      },
    ],
    check: {
      path: "/account",
      present: [{ kind: "text", selector: "main", contains: PHONE_NEW }],
      absent: [{ kind: "text", selector: "main", contains: PHONE_OLD }],
    },
    pw: {
      edit: (p) => p.locator("div").filter({ has: p.getByText("Phone", { exact: true }) }).filter({ has: p.getByRole("button", { name: "Edit" }) }).last().getByRole("button", { name: "Edit" }),
      phone: (p) => p.locator("main").getByRole("textbox"),
    },
  },
  {
    id: "booking_add_payment",
    env: "booking",
    variant: "booking_add_payment__payment_retry.yaml",
    fault: "error_then_success (503)",
    startPath: "/settings",
    write: (u) => [
      open(u("/settings"), 'h2:text-is("Payment Methods")'),
      { id: "add", type: "click", description: "Add a payment method", locator: 'button:text-is("Add New")', target: { role: "button", name: "Add New" }, risk: "read-only", postconditions: [{ kind: "visible", selector: 'role=combobox[name="Card Type"]' }] },
      { id: "type", type: "select", description: "Card type", locator: "#pm-card-type", target: { role: "combobox", name: "Card Type" }, value: "Discover", risk: "idempotent" },
      { id: "last4", type: "fill", description: "Last four digits", locator: "#pm-last-four", target: { role: "textbox", name: "Last Four Digits" }, value: "7777", risk: "idempotent" },
      { id: "expiry", type: "fill", description: "Expiry", locator: "#pm-expiry", target: { role: "textbox", name: "Expiry (MM/YY)" }, value: "09/28", risk: "idempotent" },
      { id: "holder", type: "fill", description: "Holder name", locator: "#pm-holder", target: { role: "textbox", name: "Holder Name" }, value: "Jordan Parker", risk: "idempotent" },
      {
        id: "save",
        type: "click",
        description: "Add the payment method",
        locator: 'button:text-is("Add Payment Method")',
        target: { role: "button", name: "Add Payment Method" },
        risk: "side-effecting",
        postconditions: [{ kind: "visible", selector: '[aria-label="Remove Discover ending in 7777"]', description: "card listed" }],
      },
    ],
    check: {
      path: "/settings",
      present: [{ kind: "visible", selector: '[aria-label="Remove Discover ending in 7777"]' }],
      absent: [
        { kind: "visible", selector: '[aria-label="Remove Visa ending in 4242"]' },
        { kind: "count", selector: '[aria-label="Remove Discover ending in 7777"]', max: 0 },
      ],
    },
    records: { path: "/settings", selector: '[aria-label="Remove Discover ending in 7777"]' },
  },
  {
    id: "rh_deposit_funds",
    env: "robinhood",
    variant: "rh_deposit_funds__transfer_retry.yaml",
    fault: "error_then_success (503), then misleading_success",
    startPath: "/transfers",
    write: (u) => [
      open(u("/transfers"), 'role=spinbutton[name="Amount"]'),
      { id: "amount", type: "fill", description: "Deposit amount", locator: "#xfer-amount", target: { role: "spinbutton", name: "Amount" }, value: "500", risk: "idempotent" },
      {
        id: "submit",
        type: "click",
        description: "Submit the deposit",
        locator: 'button[aria-label="Submit deposit"]',
        target: { role: "button", name: "Submit deposit" },
        risk: "side-effecting",
        postconditions: [{ kind: "text", selector: '[aria-label="Transfer history"]', contains: "$500.00", description: "deposit listed" }],
      },
    ],
    check: {
      path: "/transfers",
      present: [{ kind: "text", selector: '[aria-label="Transfer history"]', contains: "$500.00" }],
      absent: [{ kind: "text", selector: '[aria-label="Transfer history"]', contains: "No transfers yet" }],
    },
    records: { path: "/transfers", selector: '[aria-label="Transfer history"] >> text=$500.00' },
  },
];

/**
 * Held-out tasks for validating the C1/C2/C3 changes (pre-registration
 * amendment 4). Never used to design or tune anything.
 */
const SETTINGS_SAVE = { postconditions: [{ kind: "text" as const, selector: "body", contains: "Saved", description: "save confirmed" }] };
export const BW_HELDOUT: BwTask[] = [
  {
    id: "booking_change_language", env: "booking", variant: "", fault: "", startPath: "/settings",
    write: (u) => [
      open(u("/settings"), 'role=combobox[name="Language"]'),
      { id: "language", type: "select", description: "Choose French", locator: "#settings-language", target: { role: "combobox", name: "Language" }, value: "French", risk: "idempotent" },
      { id: "save", type: "click", description: "Save settings", locator: 'main button:text-is("Save Settings")', target: { role: "button", name: "Save Settings" }, risk: "side-effecting", ...SETTINGS_SAVE },
    ],
    check: { path: "/settings", present: [{ kind: "value", selector: 'role=combobox[name="Language"]', equals: "French" }], absent: [{ kind: "value", selector: 'role=combobox[name="Language"]', equals: "English" }] },
  },
  {
    id: "booking_enable_2fa", env: "booking", variant: "", fault: "", startPath: "/settings",
    write: (u) => [
      open(u("/settings"), 'role=checkbox[name="Two-Factor Authentication"]'),
      { id: "toggle", type: "click", description: "Tick two-factor authentication", locator: 'label:has-text("Two-Factor Authentication") input[type="checkbox"]', target: { role: "checkbox", name: "Two-Factor Authentication" }, risk: "side-effecting", postconditions: [{ kind: "count", selector: 'role=checkbox[name="Two-Factor Authentication"][checked=true]', min: 1, description: "box ticked" }] },
      { id: "save", type: "click", description: "Save settings", locator: 'main button:text-is("Save Settings")', target: { role: "button", name: "Save Settings" }, risk: "side-effecting", ...SETTINGS_SAVE },
    ],
    check: { path: "/settings", present: [{ kind: "count", selector: 'role=checkbox[name="Two-Factor Authentication"][checked=true]', min: 1 }], absent: [{ kind: "count", selector: 'role=checkbox[name="Two-Factor Authentication"][checked=false]', min: 1 }] },
  },
  {
    id: "booking_change_bed_preference", env: "booking", variant: "", fault: "", startPath: "/settings",
    write: (u) => [
      open(u("/settings"), 'role=combobox[name="Preferred Bed Type"]'),
      { id: "bed", type: "select", description: "Choose Queen", locator: "#pref-bed-type", target: { role: "combobox", name: "Preferred Bed Type" }, value: "Queen", risk: "idempotent" },
      { id: "save", type: "click", description: "Save travel preferences", locator: 'main button:text-is("Save Preferences")', target: { role: "button", name: "Save Preferences" }, risk: "side-effecting", ...SETTINGS_SAVE },
    ],
    check: { path: "/settings", present: [{ kind: "value", selector: 'role=combobox[name="Preferred Bed Type"]', equals: "queen" }], absent: [{ kind: "value", selector: 'role=combobox[name="Preferred Bed Type"]', equals: "" }] },
  },
  {
    id: "gmail_mark_all_read", env: "gmail", variant: "", fault: "", startPath: "/inbox",
    write: (u) => [
      open(u("/inbox"), '[aria-label="Email results"]'),
      { id: "mark", type: "click", description: "Mark all as read", locator: 'button[aria-label="Mark all as read"]', target: { role: "button", name: "Mark all as read" }, risk: "side-effecting", postconditions: [{ kind: "count", selector: 'article[aria-label^="Unread thread"]', max: 0, description: "no unread rows" }] },
    ],
    check: { path: "/inbox", present: [{ kind: "count", selector: 'article[aria-label^="Read thread"]', min: 1 }, { kind: "count", selector: 'article[aria-label^="Unread thread"]', max: 0 }], absent: [{ kind: "count", selector: 'article[aria-label^="Unread thread"]', min: 1 }] },
  },
];

/**
 * C1 confirmatory tasks (pre-registration amendment 7). Never used before.
 * Checks count unread-marked items, which the DOM faults do not change.
 */
const UNREAD = '[aria-label*="unread" i], [class*="unread" i]';
const LOADED = 'role=button[name="Run search"]';
const markAll = (id: string, env: string, path: string, label: string): BwTask => ({
  id, env, variant: "", fault: "", startPath: path,
  write: (u) => [
    open(u(path), LOADED),
    { id: "mark", type: "click", description: "Mark everything as read", locator: `button[aria-label="${label}"]`, target: { role: "button", name: label }, risk: "side-effecting", postconditions: [{ kind: "count", selector: UNREAD, max: 0, description: "no unread items" }] },
  ],
  check: { path, present: [{ kind: "visible", selector: LOADED }, { kind: "count", selector: UNREAD, max: 0 }], absent: [{ kind: "visible", selector: LOADED }, { kind: "count", selector: UNREAD, min: 1 }] },
});
export const BW_CONFIRM: BwTask[] = [
  markAll("reddit_clear_notifications", "reddit", "/notifications", "Mark all notifications as read"),
  markAll("rh_mark_notifications_read", "robinhood", "/notifications", "Mark all notifications as read"),
  markAll("reddit_mark_messages_read", "reddit", "/messages", "Mark all messages as read"),
];

/**
 * Adaptive-recovery held-out tasks (pre-registration amendment 11). Never used before.
 * Checks read order rows and checkbox state, which the DOM faults do not change.
 */
const RH_READY = 'role=button[name="Run search"]';
const MSFT_PENDING = '.rh-orders__row:has-text("MSFT"):has-text("pending")';
export const BW_ADAPT: BwTask[] = [
  {
    id: "rh_cancel_pending_order", env: "robinhood", variant: "", fault: "", startPath: "/orders",
    write: (u) => [
      open(u("/orders"), RH_READY),
      { id: "cancel", type: "click", description: "Cancel the pending MSFT order", locator: 'button[aria-label="Cancel MSFT order"]', target: { role: "button", name: "Cancel MSFT order" }, risk: "side-effecting", postconditions: [{ kind: "count", selector: MSFT_PENDING, max: 0, description: "MSFT order no longer pending" }] },
    ],
    check: { path: "/orders", present: [{ kind: "visible", selector: RH_READY }, { kind: "count", selector: MSFT_PENDING, max: 0 }, { kind: "count", selector: '.rh-orders__row:has-text("pending")', min: 2 }], absent: [{ kind: "visible", selector: RH_READY }, { kind: "count", selector: MSFT_PENDING, min: 1 }] },
  },
  {
    id: "rh_enable_extended_hours", env: "robinhood", variant: "", fault: "", startPath: "/account",
    write: (u) => [
      open(u("/account"), RH_READY),
      { id: "tick", type: "click", description: "Tick Extended Hours Trading", locator: 'label:has-text("Extended Hours Trading") input[type="checkbox"]', target: { role: "checkbox", name: "Extended Hours Trading" }, risk: "side-effecting", postconditions: [{ kind: "count", selector: 'role=checkbox[name="Extended Hours Trading"][checked=true]', min: 1, description: "box ticked" }] },
      { id: "save", type: "click", description: "Save account settings", locator: 'button[aria-label="Save settings"]', target: { role: "button", name: "Save settings" }, risk: "side-effecting", postconditions: [{ kind: "text", selector: "body", contains: "Settings Saved", description: "save confirmed" }] },
    ],
    check: { path: "/account", present: [{ kind: "visible", selector: RH_READY }, { kind: "count", selector: 'role=checkbox[name="Extended Hours Trading"][checked=true]', min: 1 }], absent: [{ kind: "visible", selector: RH_READY }, { kind: "count", selector: 'role=checkbox[name="Extended Hours Trading"][checked=false]', min: 1 }] },
  },
];
