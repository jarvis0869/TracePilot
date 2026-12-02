import { describe, expect, it } from "vitest";
import {
  ActionMachine,
  IllegalTransitionError,
  TRANSITIONS,
  STATES,
  classifyActionError,
  decide,
  parseAction,
  parseWorkflow,
  type ActionContract,
  type Failure,
} from "@tracepilot/core";

describe("state machine", () => {
  it("records ordered, causally linked transitions on the happy path", () => {
    const m = new ActionMachine("a");
    for (const s of ["RESOLVING", "VALIDATING", "EXECUTING", "VERIFYING", "SUCCEEDED"] as const) m.to(s);
    expect(m.terminal).toBe(true);
    expect(m.transitions.map((t) => t.to)).toEqual(["RESOLVING", "VALIDATING", "EXECUTING", "VERIFYING", "SUCCEEDED"]);
    expect(m.transitions[3]!.causedBy).toBe(2);
    expect(m.transitions.every((t, i) => i === 0 || t.atMs >= m.transitions[i - 1]!.atMs)).toBe(true);
  });

  it("rejects illegal transitions", () => {
    const m = new ActionMachine("a");
    expect(() => m.to("EXECUTING")).toThrow(IllegalTransitionError);
    m.to("RESOLVING");
    expect(() => m.to("SUCCEEDED")).toThrow(IllegalTransitionError);
  });

  it("terminal states have no outgoing edges and every state is in the table", () => {
    for (const s of ["SUCCEEDED", "ABSTAINED", "FAILED"] as const) expect(TRANSITIONS[s]).toEqual([]);
    for (const s of STATES) expect(TRANSITIONS[s]).toBeDefined();
  });

  it("enforces a hard transition cap as a loop backstop", () => {
    const m = new ActionMachine("loop", 10);
    m.to("RESOLVING");
    expect(() => {
      for (;;) {
        m.to("CLASSIFYING_FAILURE");
        m.to("RESOLVING");
      }
    }).toThrow(/Transition cap/);
    expect(m.transitions.length).toBeLessThanOrEqual(10);
  });
});

const base = (over: Partial<ActionContract> = {}): ActionContract =>
  parseAction({ id: "x", type: "click", description: "d", locator: "#b", risk: "read-only", ...over, ...(over.risk === "side-effecting" && !over.postconditions ? { postconditions: [{ kind: "visible", selector: "#ok" }] } : {}) });
const f = (cls: Failure["cls"], dispatch: Failure["dispatch"]): Failure => ({ cls, dispatch, message: "" });
const budget = { actionLeft: 1, runLeft: 5 };

describe("retry policy", () => {
  it("allows element recovery when nothing was dispatched, even for side-effecting actions", () => {
    expect(decide(base({ risk: "side-effecting" }), f("SELECTOR_MISSING", "not-dispatched"), budget)).toMatchObject({ allow: true, mode: "recover-element" });
  });
  it("abstains as INDETERMINATE when a side-effecting action may have executed", () => {
    expect(decide(base({ risk: "side-effecting" }), f("UNVERIFIED_COMPLETION", "dispatched"), budget)).toMatchObject({ allow: false, outcome: "ABSTAINED", indeterminate: true });
    expect(decide(base({ risk: "side-effecting" }), f("UNVERIFIED_COMPLETION", "maybe-dispatched"), budget)).toMatchObject({ allow: false, indeterminate: true });
  });
  it("re-executes read-only and idempotent actions after an unverified dispatch", () => {
    expect(decide(base(), f("UNVERIFIED_COMPLETION", "dispatched"), budget)).toMatchObject({ allow: true, mode: "re-execute" });
    expect(decide(base({ risk: "idempotent" }), f("NAVIGATION_TIMEOUT", "dispatched"), budget)).toMatchObject({ allow: true });
  });
  it("fails when the per-action or per-run budget is exhausted", () => {
    expect(decide(base(), f("SELECTOR_MISSING", "not-dispatched"), { actionLeft: 0, runLeft: 5 })).toMatchObject({ allow: false, outcome: "FAILED" });
    expect(decide(base(), f("SELECTOR_MISSING", "not-dispatched"), { actionLeft: 1, runLeft: 0 })).toMatchObject({ allow: false, outcome: "FAILED" });
  });
  it("honours allowRecovery: false", () => {
    expect(decide(base({ retry: { allowRecovery: false, maxRecoveries: 1 } }), f("SELECTOR_MISSING", "not-dispatched"), budget)).toMatchObject({ allow: false });
  });
});

describe("action contracts", () => {
  it("applies defaults", () => {
    const a = parseAction({ id: "n", type: "navigate", description: "open", url: "http://x", risk: "read-only" });
    expect(a.retry).toEqual({ allowRecovery: true, maxRecoveries: 1 });
    expect(a.timeoutMs).toBe(10_000);
  });
  it("rejects invalid contracts", () => {
    expect(() => parseAction({ id: "n", type: "navigate", description: "open", risk: "read-only" })).toThrow(/navigate requires url/);
    expect(() => parseAction({ id: "c", type: "click", description: "c", risk: "read-only" })).toThrow(/locator or a target/);
    expect(() => parseAction({ id: "s", type: "click", description: "buy", locator: "#b", risk: "side-effecting" })).toThrow(/postconditions/);
    expect(() => parseAction({ id: "bad id!", type: "assert", description: "a", risk: "read-only", postconditions: [{ kind: "url", matches: "x" }] })).toThrow();
    expect(() => parseAction({ id: "r", type: "click", description: "c", locator: "#b", risk: "read-only", retry: { maxRecoveries: 9 } })).toThrow();
    expect(() => parseAction({ id: "u", type: "click", description: "c", locator: "#b", risk: "read-only", surprise: 1 })).toThrow();
  });
  it("validates workflow ids and dependency order", () => {
    const a = { id: "a", type: "navigate", description: "a", url: "http://x", risk: "read-only" };
    expect(() => parseWorkflow([a, a])).toThrow(/Duplicate/);
    expect(() => parseWorkflow([{ ...a, dependsOn: ["b"] }])).toThrow(/unknown or later/);
  });
});

describe("failure classification", () => {
  it("distinguishes dispatched from not-dispatched timeouts using Playwright's call log", () => {
    const pre = classifyActionError(new Error("locator.click: Timeout 3000ms exceeded.\nCall log:\n  - waiting for locator('#x')"));
    expect(pre).toMatchObject({ cls: "SELECTOR_MISSING", dispatch: "not-dispatched" });
    const post = classifyActionError(new Error("locator.click: Timeout 3000ms exceeded.\nCall log:\n  - performing click action\n  - click action done\n  - waiting for scheduled navigations to finish"));
    expect(post).toMatchObject({ cls: "UNVERIFIED_COMPLETION", dispatch: "maybe-dispatched" });
  });
  it("recognizes strict-mode, actionability, detachment and network errors", () => {
    expect(classifyActionError(new Error("strict mode violation: locator('button') resolved to 2 elements")).cls).toBe("SELECTOR_AMBIGUOUS");
    expect(classifyActionError(new Error("element is not visible")).cls).toBe("NOT_ACTIONABLE");
    expect(classifyActionError(new Error("Element is not attached to the DOM")).cls).toBe("DETACHED");
    expect(classifyActionError(new Error("page.goto: net::ERR_CONNECTION_REFUSED")).cls).toBe("NETWORK_FAILURE");
  });
});
