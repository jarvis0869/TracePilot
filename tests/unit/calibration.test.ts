import { describe, expect, it } from "vitest";
import { conditionApplies } from "../../apps/fixtures/src/faults.js";
import { replay, type Trial } from "../../benchmarks/calibration/sweep.js";

const trial = (events: Trial["events"], over: Partial<Trial> = {}): Trial => ({ task: "t", split: "dev", condition: "redesign", seed: 1, reported: "SUCCEEDED", correct: true, incorrect: false, duplicate: false, events, ...over });

describe("calibration replay", () => {
  it("acts on an accepted recovery that clears both thresholds", () => {
    expect(replay(trial([{ action: "a", risk: "idempotent", decision: "accept", score: 0.7, margin: 0.2 }]), 0.55, 0.1).completed).toBe(true);
  });
  it("abstains below the margin and applies the side-effect bonus", () => {
    expect(replay(trial([{ action: "a", risk: "idempotent", decision: "accept", score: 0.7, margin: 0.05 }]), 0.55, 0.1).abstained).toBe(true);
    expect(replay(trial([{ action: "a", risk: "side-effecting", decision: "accept", score: 0.6, margin: 0.3 }]), 0.55, 0.1).abstained).toBe(true);
  });
  it("keeps the recorded harm when every recovery acts", () => {
    const r = replay(trial([{ action: "a", risk: "idempotent", decision: "accept", score: 0.9, margin: 0.5 }], { correct: false, incorrect: true }), 0.4, 0);
    expect(r.incorrect).toBe(true);
  });
  it("never acts on a recovery the engine refused", () => {
    expect(replay(trial([{ action: "a", risk: "idempotent", decision: "abstain", abstainReason: "no-identity-evidence", score: 0.9, margin: 0.5 }]), 0, 0).abstained).toBe(true);
  });
});

describe("condition applicability", () => {
  it("uses the primary fault of composite conditions", () => {
    expect(conditionApplies(["text-change", "id-mutation"], "redesign")).toBe(true);
    expect(conditionApplies(["similar-decoy"], "decoy")).toBe(true);
    expect(conditionApplies(["text-change"], "decoy")).toBe(false);
    expect(conditionApplies([], "clean")).toBe(true);
  });
});
