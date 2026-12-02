# Why TracePilot failed where Similo succeeded, and what changes generalize

Scope: the 6 P0-B redesign trials in which TracePilot failed and Similo succeeded, the changes derived from them, and their validation on held-out scenarios. Published P0-B results are not changed. All changes are engine options that are off by default.

## 1. The six failures

| Task | Trials | TracePilot | Root cause |
|---|---|---|---|
| `rh_deposit_funds` | 3 | ABSTAINED | Lexical near-tie: "Deposit funds" (correct) 0.718 vs the "Deposit" tab 0.689, margin 0.029 < 0.10 |
| `booking_add_payment` | 3 | FAILED | The fixed per-run recovery cap (5) refused the 6th recovery. The first 5 had margins 0.13 to 0.43, and all were correct |

Traces: `results/external/diagnostics/redesign-failures.json`.

## 2. Architectural and algorithmic differences

| | TracePilot (frozen) | Similo |
|---|---|---|
| Decision | Threshold, margin and identity-evidence rules; abstains when unsure | Always picks the best score |
| Name and text | Soft token Jaccard plus edit similarity, weight 0.35 | Levenshtein, weight 1.5 of 11.5 |
| Position | Not used | On-screen location (weight 0.5), area, shape |
| Structure | Tag and depth only, weight 0.05 | Absolute XPath and ID-XPath (0.5 each) |
| Nearby text | **Stored in learned fingerprints but not scored** | Neighbor words, weight 1.5 |
| Global limits | 5 recoveries per run | None |

Both lexical near-ties are cases where the name points to a different element and the context points to the right one. Similo uses context; frozen TracePilot stored it and ignored it.

Similo's lack of abstention is also visible. In a diagnostic replay of the deposit page before the amount was filled in, Similo picked "Run search" for the submit button, with no warning. TracePilot never acts without passing its thresholds.

## 3. Latency

A TracePilot recovery costs about 1.45 s: the 1 s resolve wait for the recorded locator (Similo-healed Playwright waits the same), a 250 ms DOM-quiet wait, a second 150 ms quiet wait, then about 190 ms of snapshot and ranking.

C3 removed the second quiet wait. It saved about 300 ms at the median on TraceBench, but it lost 5 of 15 delayed-render trials (all at seed 303, the longest delay). That wait is not redundant: it gives late renders one more chance. C3 is rejected.

## 4. Changes and held-out results

| Change | Idea | Status |
|---|---|---|
| C1 `useContextFeatures` | Score nearby text and ancestor path for learned targets (weight 0.10 each). Never identity evidence. Thresholds, margin and identity rule unchanged | Promising; not adopted yet (see 5) |
| C2 `scaleRunBudget` | Run budget = max(5, element actions) | No effect on held-out tasks; not adopted (loosens a global limit) |
| C3 `singleSettle` | Skip the second quiet wait | Rejected (lowers delayed-render completion) |

Held-out validation (pre-registration amendments 4 to 6):

| Scenario | Frozen D | D-C1C3 | D-C1 (exploratory) | Similo | Strong Playwright |
|---|---|---|---|---|---|
| H2 redesign, 4 new BreakingWeb tasks | 3/12 | 12/12 | 12/12 | 12/12 | 0/12 |
| H2 decoy | 12/12 | 12/12 | 12/12 | 12/12 | 0/12 |
| H2 clean | 12/12 | 12/12 | 12/12 | 12/12 | 12/12 |
| H1 TraceBench faulted, verified | 66/90 | 61/90 | not run | not run | not run |
| Incorrect actions, silent failures, duplicates (H1 and H2) | 0 | 0 | 0 | 0 | 0 |

The 9 H2 abstentions of frozen D are the same failure mode as `rh_deposit_funds`: a renamed save button almost tied with the page's other save button (margins 0.037 and 0.067). C1 resolved all of them correctly.

## 5. Decision

- Under the pre-registered rule, the C1+C3 bundle is **not adopted**: it passed H2 but lost completion on H1, because of C3.
- C1 alone fixed the held-out redesign failures with no safety cost, but that evidence is exploratory: D-C1 was added after H1, and C1 is inert on TraceBench (declared targets). It needs its own pre-registered test before it becomes a default.
- Main risk of C1, not yet tested: a redesign that swaps two controls. Then the old position and neighbors point to the wrong element, and only the name points to the right one. Similo has the same risk. The confirmatory test must include a swap fault, and TraceBench must run with learned fingerprints so that C1 is active there.
- C2 is not adopted. It would have fixed the 3 `booking_add_payment` failures, but it loosens a global limit, and nothing in the held-out data needed it. This is the owner's decision.

## 6. What was not changed

No threshold, margin, identity rule, side-effect policy, budget default or benchmark check was changed to improve a score.
