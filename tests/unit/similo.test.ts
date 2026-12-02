import { describe, expect, it } from "vitest";
import { similoScore, type SimiloAttrs } from "../../benchmarks/external/similo.js";

const base: SimiloAttrs = {
  tag: "button", class: "btn primary", name: undefined, id: "save", href: undefined, alt: undefined,
  xpath: "/html[1]/body[1]/main[1]/button[1]", idxpath: "//*[@id='save']", is_button: "yes",
  location: "100,200", x: "100", y: "200", w: "80", h: "30", area: "2400", shape: "266",
  visible_text: "save settings", neighbor_text: "workspace settings cancel",
};
// Weights of the attributes defined in `base` (name, href and alt are undefined).
const MAX = 1.5 + 0.5 + 1.5 + 0.5 + 0.5 + 0.5 + 0.5 + 0.5 + 0.5 + 1.5 + 1.5;

describe("Similo port", () => {
  it("scores an identical element with the sum of the defined attributes' weights", () => {
    expect(similoScore(base, base)).toBeCloseTo(MAX, 10);
  });
  it("a changed id costs exactly the id weight (1.5) and lowers idxpath similarity", () => {
    const s = similoScore(base, { ...base, id: "save-r2", idxpath: "//*[@id='save-r2']" });
    expect(s).toBeLessThan(MAX - 1.5 + 1e-9);
    expect(s).toBeGreaterThan(MAX - 2.0);
  });
  it("location similarity falls to 0 at 100 px", () => {
    const far = similoScore(base, { ...base, location: "100,300", x: "100", y: "300" });
    expect(similoScore(base, base) - far).toBeCloseTo(0.5, 10);
  });
  it("prefers the element with the same text over a renamed one, all else equal", () => {
    expect(similoScore(base, base)).toBeGreaterThan(similoScore(base, { ...base, visible_text: "apply" }));
  });
});
