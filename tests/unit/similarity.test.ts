import { describe, expect, it } from "vitest";
import { editSimilarity, jaccard, levenshtein, normalizeText, softJaccard, textSimilarity, tokens } from "@tracepilot/recovery";

describe("normalizeText", () => {
  it("lowercases, strips punctuation and diacritics, collapses whitespace", () => {
    expect(normalizeText("  Save   Settings! ")).toBe("save settings");
    expect(normalizeText("Café_menu-item")).toBe("cafe menu item");
    expect(normalizeText(null)).toBe("");
  });
  it("tokenizes into a set", () => {
    expect([...tokens("Save save settings")]).toEqual(["save", "settings"]);
  });
});

describe("jaccard / softJaccard", () => {
  it("is 1 for identical token sets regardless of order", () => {
    expect(jaccard("save settings", "Settings save")).toBe(1);
  });
  it("is 0 when either side is empty (no evidence)", () => {
    expect(jaccard("", "save")).toBe(0);
  });
  it("computes |A∩B|/|A∪B|", () => {
    expect(jaccard("save settings", "save changes")).toBeCloseTo(1 / 3);
  });
  it("soft variant matches morphological prefixes of length >= 4", () => {
    expect(softJaccard("deploy now", "create deployment")).toBeCloseTo(1 / 3);
    expect(jaccard("deploy now", "create deployment")).toBe(0);
  });
  it("soft variant does not match short prefixes", () => {
    expect(softJaccard("go", "google")).toBe(0);
  });
});

describe("levenshtein", () => {
  it("handles classic cases", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("", "abc")).toBe(3);
    expect(levenshtein("same", "same")).toBe(0);
  });
  it("is symmetric", () => {
    expect(levenshtein("flaw", "lawn")).toBe(levenshtein("lawn", "flaw"));
  });
  it("caps input length to bound worst-case cost", () => {
    expect(levenshtein("a".repeat(10_000), "b".repeat(10_000), 64)).toBe(64);
  });
});

describe("textSimilarity", () => {
  it("is 1 on normalized equality", () => {
    expect(textSimilarity("Search", " search ")).toBe(1);
  });
  it("stays within [0,1]", () => {
    for (const [a, b] of [["a", "b"], ["save settings", "save settings draft"], ["x", ""]] as const) {
      const s = textSimilarity(a, b);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
  });
  it("prefers small edits over unrelated strings", () => {
    expect(textSimilarity("Save settings", "Save setting")).toBeGreaterThan(textSimilarity("Save settings", "Cancel"));
    expect(editSimilarity("abc", "abd")).toBeCloseTo(2 / 3);
  });
});
