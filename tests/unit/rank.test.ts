import { describe, expect, it } from "vitest";
import {
  DEFAULT_RANKING,
  admissible,
  rankCandidates,
  scoreCandidate,
  toTarget,
  type ElementFingerprint,
  type TargetFingerprint,
} from "@tracepilot/recovery";

let nextCid = 1;
function fp(p: Partial<ElementFingerprint>): ElementFingerprint {
  return {
    cid: nextCid++,
    tag: "button",
    role: "button",
    name: "",
    text: p.name ?? "",
    label: null,
    testId: null,
    id: null,
    nameAttr: null,
    type: null,
    aria: {},
    container: null,
    nearbyText: "",
    depth: 6,
    siblingIndex: 0,
    visible: true,
    enabled: true,
    inModal: null,
    path: "",
    ...p,
  };
}

const dialog = { role: "dialog", name: "Workspace settings" };
const saveTarget: TargetFingerprint = { role: "button", name: "Save settings", container: "Workspace settings", containerRole: "dialog" };

describe("scoreCandidate", () => {
  it("contributions sum to the total score and weights renormalize to 1", () => {
    const s = scoreCandidate(saveTarget, fp({ name: "Save changes", container: dialog }));
    const sum = s.contributions.reduce((a, c) => a + c.contribution, 0);
    const wsum = s.contributions.reduce((a, c) => a + c.weight, 0);
    expect(sum).toBeCloseTo(s.score, 10);
    expect(wsum).toBeCloseTo(1, 10);
  });
  it("only uses features the target specifies", () => {
    const s = scoreCandidate({ name: "Search" }, fp({ name: "Search" }));
    expect(s.contributions.map((c) => c.feature)).toEqual(["name"]);
    expect(s.score).toBe(1);
  });
  it("gives an exact semantic match a perfect score", () => {
    expect(scoreCandidate(saveTarget, fp({ name: "Save settings", container: dialog })).score).toBeCloseTo(1);
  });
  it("ablation: without semantic features only name is scored", () => {
    const s = scoreCandidate(saveTarget, fp({ name: "Save settings" }), { ...DEFAULT_RANKING, useSemanticFeatures: false });
    expect(s.contributions.map((c) => c.feature)).toEqual(["name"]);
  });
});

describe("admissible (hard constraints)", () => {
  it("rejects hidden, disabled and role-incompatible elements", () => {
    expect(admissible(fp({ visible: false }), "click")).toMatch(/not visible/);
    expect(admissible(fp({ enabled: false }), "click")).toMatch(/disabled/);
    expect(admissible(fp({ role: "textbox", tag: "input" }), "click")).toMatch(/not clickable/);
    expect(admissible(fp({ role: "button" }), "fill")).toMatch(/not fillable/);
    expect(admissible(fp({ role: "combobox", tag: "select" }), "select")).toBeNull();
  });
});

describe("rankCandidates decisions", () => {
  it("accepts a clearly best candidate", () => {
    const r = rankCandidates(saveTarget, [fp({ name: "Save changes", container: dialog }), fp({ name: "Cancel", container: dialog })], "click");
    expect(r.decision.kind).toBe("accept");
    if (r.decision.kind === "accept") expect(r.decision.best.fingerprint.name).toBe("Save changes");
  });

  it("abstains when the top two are indistinguishable (margin)", () => {
    const r = rankCandidates(saveTarget, [fp({ name: "Save settings", container: dialog }), fp({ name: "Save settings", container: dialog })], "click");
    expect(r.decision).toMatchObject({ kind: "abstain", reason: "ambiguous" });
  });

  it("ablation: without the margin check it picks the first of identical twins", () => {
    const r = rankCandidates(saveTarget, [fp({ name: "Save settings", container: dialog }), fp({ name: "Save settings", container: dialog })], "click", {
      ...DEFAULT_RANKING,
      useMargin: false,
    });
    expect(r.decision.kind).toBe("accept");
  });

  it("abstains below the confidence threshold", () => {
    const r = rankCandidates(saveTarget, [fp({ name: "Delete workspace", role: "link", tag: "a" })], "click");
    expect(r.decision).toMatchObject({ kind: "abstain", reason: "low-confidence" });
  });

  it("respects a stricter threshold override (side-effecting actions)", () => {
    const c = [fp({ name: "Save changes", container: dialog })];
    const s = rankCandidates(saveTarget, c, "click").ranked[0]!.score;
    expect(rankCandidates(saveTarget, c, "click", DEFAULT_RANKING, s + 0.01).decision.kind).toBe("abstain");
  });

  it("abstains when the best match is supported only by role and container", () => {
    const r = rankCandidates(saveTarget, [fp({ name: "Apply", container: dialog })], "click");
    expect(r.decision).toMatchObject({ kind: "abstain" });
  });

  it("reports no-candidates when everything is filtered out", () => {
    const r = rankCandidates(saveTarget, [fp({ visible: false })], "click");
    expect(r.decision).toMatchObject({ kind: "abstain", reason: "no-candidates" });
    expect(r.rejected).toHaveLength(1);
  });

  it("is deterministic: ties broken by document order", () => {
    const a = fp({ name: "Next" });
    const b = fp({ name: "Next" });
    const r1 = rankCandidates({ name: "Next" }, [b, a], "click", { ...DEFAULT_RANKING, useMargin: false });
    const r2 = rankCandidates({ name: "Next" }, [a, b], "click", { ...DEFAULT_RANKING, useMargin: false });
    expect(r1.ranked.map((x) => x.cid)).toEqual(r2.ranked.map((x) => x.cid));
    expect(r1.ranked[0]!.cid).toBe(Math.min(a.cid, b.cid));
  });
});

describe("contextual constraints", () => {
  it("excludes candidates outside an open modal dialog", () => {
    const decoy = fp({ name: "Save settings draft", container: { role: "region", name: "Release notes" }, inModal: false });
    const real = fp({ name: "Save changes", container: dialog, inModal: true });
    const r = rankCandidates(saveTarget, [decoy, real], "click");
    expect(r.rejected.find((x) => x.cid === decoy.cid)?.reason).toMatch(/outside the open modal/);
    expect(r.ranked.map((x) => x.cid)).toEqual([real.cid]);
  });

  it("scopes to the target container while it still exists", () => {
    const decoy = fp({ name: "Search logs", container: { role: "region", name: "Build logs" } });
    const real = fp({ name: "Go", type: "submit", container: { role: "search", name: "Project search" } });
    const t: TargetFingerprint = { role: "button", name: "Search", type: "submit", container: "Project search", containerRole: "search" };
    const r = rankCandidates(t, [decoy, real], "click");
    expect(r.decision.kind).toBe("accept");
    if (r.decision.kind === "accept") expect(r.decision.best.cid).toBe(real.cid);
  });

  it("falls back to the whole page when the container is gone", () => {
    const moved = fp({ name: "Save settings", container: { role: "region", name: "Preferences" } });
    const r = rankCandidates(saveTarget, [moved], "click");
    expect(r.ranked).toHaveLength(1);
  });

  it("ablation: without context the lexically closer decoy wins", () => {
    const decoy = fp({ name: "Save settings draft", container: { role: "region", name: "Release notes" }, inModal: false });
    const real = fp({ name: "Apply", container: dialog, inModal: true });
    const r = rankCandidates(saveTarget, [decoy, real], "click", { ...DEFAULT_RANKING, useContainer: false });
    expect(r.ranked[0]!.cid).toBe(decoy.cid);
  });
});

describe("toTarget", () => {
  it("projects a fingerprint into a target and drops empty values", () => {
    const t = toTarget(fp({ name: "Next", container: { role: "group", name: "Step 1" }, label: null, testId: null }));
    expect(t).toMatchObject({ role: "button", name: "Next", container: "Step 1", containerRole: "group" });
    expect(t.label).toBeUndefined();
  });
});

describe("C1 context features (experimental, off by default)", () => {
  const t = { role: "button", name: "Submit deposit", nearbyText: "Amount", path: "main/div/form" };
  const real = fp({ name: "Deposit funds", nearbyText: "Amount", path: "main/div/form" });
  const tab = fp({ name: "Deposit", nearbyText: "Transfers", path: "main/div/nav" });
  it("does not change scores when off", () => {
    expect(scoreCandidate(t, real).contributions.map((c) => c.feature)).toEqual(["name", "role"]);
  });
  it("adds neighbor and path evidence when on, and never counts it as identity evidence", () => {
    const on = { ...DEFAULT_RANKING, useContextFeatures: true };
    const r = scoreCandidate(t, real, on), w = scoreCandidate(t, tab, on);
    expect(r.contributions.map((c) => c.feature)).toEqual(["name", "role", "neighbors", "path"]);
    expect(r.score).toBeGreaterThan(w.score);
    // A candidate that matches only by context (no name evidence) is still rejected.
    const ctxOnly = rankCandidates({ role: "button", name: "Save", nearbyText: "Amount", path: "main/div/form" }, [fp({ name: "Zzz", nearbyText: "Amount", path: "main/div/form" })], "click", on);
    expect(ctxOnly.decision.kind).toBe("abstain");
  });
});
