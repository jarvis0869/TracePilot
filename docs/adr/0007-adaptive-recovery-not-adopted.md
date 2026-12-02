# ADR 0007: Adaptive resolve (A1, A1F, A1A2) not adopted

Status: accepted (experimental branch; `main` does not contain these options)

## Context

Profiling (dev split) showed that 69% of a recovered action's time is the 1000 ms wait for a missing preferred locator. Ranking takes under 1 ms, and snapshots about 8 ms. So progressive ranking, fingerprint caching and a visual stage were not built: they could not change latency or correctness measurably. Three wait strategies were built instead, all off by default:

- A1 `adaptiveResolve`: give up on a missing locator once the DOM is quiet for 250 ms.
- A1F `adaptiveFallback`: after A1, if ranking finds no good-enough candidate, spend the unused part of the original waits on the preferred locator. Bounded by the original budget.
- A2 `reobserve`: after an insufficient ranking, wait once for a DOM change (up to 1500 ms), then re-resolve.

## Decision

None is adopted (pre-registration amendment 11). A1F and A1A2 were safe, with 0 wrong actions, duplicates or silent failures, and halved median latency. But both lost 3 of 6 delayed-render trials on held-out BreakingWeb tasks, where an early failover exposed look-alike siblings and ranking abstained as ambiguous. A1 alone lost every delayed-render trial.

## Consequences

- The engine keeps the fixed 1000 ms resolve wait. Recovery is slower but more reliable when elements render late.
- The options stay on the experimental branch, so the experiment can be re-run. A future version might also trigger the fallback on ambiguity when the preferred locator has not appeared yet. That needs a new pre-registered test.
- Simplicity also favours the decision: the current engine has one wait rule, and the candidates add two or three.
