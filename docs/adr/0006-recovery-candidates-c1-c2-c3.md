# ADR 0006: Recovery candidates C1, C2 and C3 stay off

Status: accepted (experimental branch only; `main` does not contain these options)

## Context

Six P0-B redesign failures had two causes: lexical near-ties, which made the engine abstain, and a fixed run recovery cap of 5. Three engine options were proposed (pre-registration amendment 4). Each is off by default:

- C1 `useContextFeatures`: score nearby text and the ancestor path (weight 0.10 each) when the target came from a learned fingerprint. These features never count as identity evidence.
- C2 `scaleRunBudget`: run recovery cap = max(5, element actions).
- C3 `singleSettle`: skip the second DOM-quiet wait.

## Decision

- **C3 rejected.** On H1 it lost 5 delayed-render trials (10/15 against 15/15). The second quiet wait gives late elements another chance to appear.
- **C2 disabled.** It loosens a global safety limit. The owner did not approve it.
- **C1 not adopted.** It was tested alone in a pre-registered confirmatory test (amendment 7). Safety held: no wrong-control clicks, including on adversarial swapped buttons, where Similo clicked the wrong button 3 times. It helped on decoys (9/9 against 3/9). But non-inferiority failed on TraceBench delayed render (11/15 against 12/15). An exploratory repeat points to a timing race that both variants share, but the rule was fixed in advance and is applied as written.

## Consequences

- The engine defaults are unchanged. Published results stay reproducible.
- The options remain in the experimental branch, so the experiments can be re-run.
- Adopting C1 later needs a new pre-registered test with its rule fixed in advance. That test should remove the delayed-render race first, or test equivalence with stated margins.
