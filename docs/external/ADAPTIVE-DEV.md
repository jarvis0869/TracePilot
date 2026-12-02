# Adaptive recovery: development findings (dev split only)

Status: development. No held-out or confirmatory data was used. Nothing here is adopted.

## Literature

- Similo (Nass et al., TOSEM 2023): 14 weighted DOM properties, always acts on the top candidate. It never abstains, which is why it clicked the swapped button in K1.
- VON Similo (ICST 2023): merges visually overlapping nodes; reported 94.7% against 83.8% accuracy. An independent replication (Kluge and Stocco, 2025) found more false positives, and proposed HybridSimilo. No paper named "Similo++" was found.
- Learning to rank (Coppola et al., JSS 2025): fixed-weight similarity was robust to weight changes; LTR gave no clear gain and needs labelled data we do not have without training on test tasks. Not pursued.

## Profile (`results/dev-adaptive/states.json`, dev seeds 1818/1919)

A recovered action took 1449 ms at P50: 1002 ms waiting for the missing preferred locator, about 255 ms settle wait, 158 ms discovery (150 ms quiet wait plus about 8 ms snapshot), and under 1 ms ranking. Progressive ranking and fingerprint caching could save at most about 10 ms, so they were not built. A visual stage was not built either. Position evidence is what misled Similo on swapped buttons, and no dev failure needed it.

## Candidates (engine options, off by default)

- **A1 adaptiveResolve**: stop waiting for a missing locator once the DOM is quiet for 250 ms.
- **A2 reobserve**: after a low-confidence or empty ranking, wait once for a DOM change (up to 1500 ms), then re-resolve.
- **A1F adaptiveFallback**: with A1, after a low-confidence or empty ranking, wait for the preferred locator for the unused part of the original waits (resolve 1000 ms plus settle 1500 ms), then re-resolve. Never waits longer than the original path.

None of them changes thresholds, margin, the identity rule, postconditions or the side-effect policy. Re-resolved elements still pass the identity check.

## Dev results (faulted trials; 0 incorrect, 0 silent, 0 duplicate for every variant)

| Run | D | A1 | A1F | A2 | A1A2 |
|---|---|---|---|---|---|
| dev grid, run 1: completion / P50 / P95 ms | 20/28, 3044, 4459 | 18/28, 1523, 3200 | 20/28, 1562, 4107 | 20/28, 3003, 5865 | 20/28, 1646, 3629 |
| dev grid, run 2 | 20/28, 3024, 4463 | 18/28, 1520, 3221 | 20/28, 1580, 4106 | 20/28, 3009, 5858 | 20/28, 1560, 3665 |
| delayed render, 10 new seeds | 20/20 | **5/20** | 20/20 | 20/20 | 20/20 |

- The two completions A1 lost were delayed-render trials. A1 gave up before the late button existed, and ranking then correctly abstained ("best score 0.19 < 0.55"). On the larger delayed sample A1 alone completes 25%: it must not be used alone.
- A1F and A1A2 keep D's completion and roughly halve P50. A1F's P95 is higher than A1A2's because, when the target is truly gone, it spends the unused budget before abstaining; that is bounded by D's own wait.
- Bugs found and fixed during development: the in-page wait for A2 was passed as a function, which tsx serializes with a helper missing in the page, so it always threw (regression test `tests/integration/reobserve.test.ts`); and a race where the element appeared between snapshot and wait.
