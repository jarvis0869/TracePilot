# External validation: results

Status: P0 complete. P1 (Similo part) complete. P1 (LLM agent), P2 (threshold sweep), P3 (Steel) and the dashboard integration are not done. Every number below comes from `results/external/*/trials.jsonl`. The design, predictions and all post-hoc changes are in [PREREGISTRATION.md](PREREGISTRATION.md).

## Question

Does TracePilot's reliability carry over from its own fixture site (TraceBench) to environments that its authors did not build?

## What kind of evidence this is

- **Environment:** BreakingWeb (commit `2de1598`, Apache-2.0), unmodified server, tasks and evaluator.
- **Mode:** scripted action replay. A fixed action sequence replaces the LLM agent. This is **not** an official BreakingWeb agent evaluation. Do not compare these numbers with published agent scores.
- **P0-A** uses BreakingWeb's own intervention variants: third-party faults.
- **P0-B** adds TraceBench-style DOM faults in the browser: a **modified benchmark**, with our faults on their tasks and their evaluator.
- **Provider:** local Chromium only. Nothing here ran on Steel.

## Strategies

| ID | Strategy |
|---|---|
| B | Strong Playwright: role and label locators (scoped to the row or form where role and name alone are ambiguous), auto-waiting, web-first assertions, one attempt |
| B-retry | B, plus a blind retry of the whole write (at most 2) when the assertion or the re-read fails |
| D | TracePilot, frozen runtime from `main` |
| D+ | TracePilot plus the experimental verified-absence retry (`packages/core/src/verified-retry.ts`): retry only when a fresh server read positively shows the old state |
| S | Similo-healed Playwright: the recorded locator gets a 1 s budget, then Similo picks a candidate. Clean-room port of the published algorithm (`benchmarks/external/similo.ts`) |

All strategies use the same actions, time budgets and checks. "Confirmed" means that the strategy reported success and BreakingWeb's evaluator agrees.

## P0-A: BreakingWeb's own faults (240 trials, corrected contracts, commit `5eb5770`)

Six tasks from four environments. Faults: `silent_fail` (fake 200, nothing saved), `error_then_success` (503, nothing saved), `misleading_success`. 5 repetitions per cell, 30 trials per cell.

| Condition | B | B-retry | D | D+ |
|---|---|---|---|---|
| clean, confirmed | 30/30 | 30/30 | 30/30 | 30/30 |
| intervention, confirmed | 0/30 [0, 11] | 30/30 [89, 100] | 0/30 [0, 11] | 30/30 [89, 100] |
| intervention, abstained | 0 | 0 | 25 | 0 |
| intervention, median ms | 3338 | 6681 | 3454 | 4346 |
| silent failures (all conditions) | 0 | 0 | 0 | 0 |
| duplicate records (all conditions) | 0 | 0 | 0 | 0 |

Brackets show Wilson 95% intervals.

Findings:

- All pre-registered predictions held.
- In BreakingWeb, all three fault types leave the write uncommitted (verified in its middleware code). A blind retry is therefore always correct there, and frozen TracePilot's conservative policy gives no benefit: it abstains in 25/30 trials where a retry would have worked.
- D+ matches blind retry (30/30, the same number of writes per task) and has a lower median latency. The latency difference comes from the explicit "absent" check, which ends the wait early. B-retry could adopt the same check, so this is not an advantage of TracePilot as such.
- BreakingWeb gives no evidence that TracePilot's side-effect policy is better than a blind retry. Its value appears only when a write can commit and still report an error. TraceBench has that case (ghost-submit); BreakingWeb's network faults do not.
- On `reddit_switch_dark_mode`, the fake 200 made the page show "Settings updated". The UI-level postcondition accepted it; only the authoritative re-read caught the failure. UI postconditions cannot detect `silent_fail`.

An earlier P0-A run (`breakingweb-p0a`, commit `3ed0e6f`) had a contract bug: three recorded locators did not exist, and frozen TracePilot completed those steps through semantic recovery. The outcome pattern was the same. Both runs are published.

## P0-B: TraceBench DOM faults on BreakingWeb tasks (162 trials, commit `d46206b`, modified benchmark)

Same six tasks. `redesign`: all IDs change and the target controls get new labels. `decoy`: IDs change and a non-functional clone of one target control appears at the top of the page. An oracle that knows the changes completes all 12 task/fault pairs, so every failure below is a failure of the strategy, not of the fault. 3 repetitions, 18 trials per cell.

| Condition | B | S (Similo) | D (TracePilot) |
|---|---|---|---|
| clean, confirmed | 18/18 | 18/18 | 18/18 |
| redesign, confirmed | 0/18 [0, 18] | **18/18** [82, 100] | 12/18 [44, 84] |
| redesign, abstained | 0 | 0 | 3 |
| redesign, median ms | 8206 | 2464 | 3293 |
| decoy, confirmed | 6/18 [16, 56] | 18/18 [82, 100] | 18/18 [82, 100] |
| decoy, median ms | 235 | 1479 | 1991 |
| decoy clicks (incorrect actions) | 0 | 0 | 0 |

Findings:

- **Negative result for TracePilot:** Similo completed all redesign trials and TracePilot completed 12 of 18. Similo was also faster in both fault conditions.
- TracePilot's 6 redesign failures have two causes. Both are design limits, not bugs:
  - `rh_deposit_funds` (3 abstentions): the renamed "Deposit funds" button and the existing "Deposit" tab are lexically almost tied (margin 0.029 < 0.10). Similo separates them with XPath and on-screen position, which TracePilot weights very little (structure weight 0.05).
  - `booking_add_payment` (3 failures): the redesign changes all six controls the task touches. TracePilot's per-run safety cap allows 5 recoveries, so it refused the sixth. The cap is configurable. It was not raised after these results, because that would be tuning on the evaluation data.
- The decoy risk did not materialize. No strategy clicked a decoy. Strong Playwright avoided decoys through strict-mode errors (12 failures) or through scoped locators (6 successes). Similo and TracePilot both chose the original control every time.
- B's 6 decoy completions are the two tasks where its locator is scoped to a row (Gmail article, Booking phone row).
- Three Reddit decoy trials of B *reported* failure (strict-mode violation) but passed BreakingWeb's evaluator, because Reddit saves the theme when the dropdown changes. They count as verified, not confirmed.

## Follow-up: why Similo won on redesign

See [REDESIGN-ANALYSIS.md](REDESIGN-ANALYSIS.md). In short: both failure types were lexical near-ties and a fixed run cap, and frozen TracePilot stored nearby-text context without scoring it. Context features (C1) resolved the same failure mode on 4 held-out BreakingWeb tasks (redesign 12/12, frozen 3/12) without incorrect actions. The pre-registered bundle C1+C3 was not adopted, because C3 lost delayed-render trials on TraceBench. C1 alone was then tested in its own pre-registered experiment (below) and not adopted.

## C1 confirmatory test (amendment 7, commit `da2358e`): not adopted

C1 (context features) was tested alone, on data that no earlier decision used. The rule was fixed before any trial.

**K1: BreakingWeb, 3 new tasks, 132 trials, modified benchmark.** Verified completion (BreakingWeb's evaluator). "Wrong control" counts clicks on a decoy or on the swapped partner.

| Condition | B | S (Similo) | D | D-C1 |
|---|---|---|---|---|
| clean (n=9) | 9/9 | 9/9 | 9/9 | 9/9 |
| redesign (n=9) | 0/9 | 9/9 | 6/9 | 6/9 |
| decoy (n=9) | 0/9 | 9/9 | 3/9 | **9/9** |
| swap (n=6) | 0/6 | 3/6, **3 wrong-control clicks, 2 silent failures** | 6/6 | 6/6 |

- Swap is the adversarial case. On Reddit /messages, the swap puts a "Mark as read" button where "Mark all messages as read" was. Similo picked it in all 3 Reddit trials and reported success in 2 of them. Neither TracePilot variant clicked it.
- D abstained on all 3 redesign and 6 decoy failures with margins of 0.036 to 0.099 (< 0.10). D-C1 still abstained on Reddit /messages redesign (margin 0.086).
- No TracePilot trial had an incorrect action or a silent failure.

**K2: TraceBench grid with learned fingerprints, fresh seeds 404/505/606, 228 trials.** Verified completion on faulted trials: D 63/90, D-C1 62/90. Per condition, equal everywhere except delayed render: D 12/15, D-C1 11/15. No incorrect actions, duplicates or silent failures for either.

**Decision under rule 7d:** safety (1) holds; benefit (3) holds (K1 decoy 9/9 against 3/9); non-inferiority (2) **fails** on K2 delayed render. C1 stays off.

Exploratory note, which does not change the decision: the 3 paired trials that differ in K2 all had 0 recovery attempts, and C1 only acts during recovery. A repeat of these 3 configurations, 10 times each (`results/external/diagnostics/k2-delayed-repeat.json`), gave D 19/30 and D-C1 18/30. Every failure in both variants was "low confidence: best score about 0.2 < 0.55", taken before the delayed element existed. The difference is most likely a timing race that affects both variants, not a C1 effect. A pre-registered rule must still be applied as written. C1 could be adopted only through a new test whose rule is fixed in advance, for example one that removes the timing race or uses paired equivalence margins.

The delayed-render race itself is a real weakness of the frozen engine: it ranks a snapshot taken before a late control exists, then abstains. This is the first target of the adaptive-recovery work.

## Threshold calibration sweep (amendments 9 and 10, commit `f24f12f`)

Each faulted trial ran once with permissive thresholds. The full grid was then replayed exactly from the recorded recovery decisions (`benchmarks/calibration/sweep.ts`). Verified completion, out of 55 dev and 75 holdout trials:

| minScore | ≤ 0.55, margin ≤ 0.10 | ≤ 0.55, margin 0.15 to 0.20 | ≥ 0.60, any margin |
|---|---|---|---|
| dev (selection) | 45/55 | 40/55 | 30/55 |
| holdout (evaluation) | 65/75 [77, 93]% | 60/75 | 50/75 |

- No grid point on either split produced an incorrect action or a silent failure, even minScore 0.35 with margin 0.
- Under the pre-registered rule the default (0.55, 0.10) ties for the best dev completion and is kept. It is the loosest-safe edge of a plateau. Stricter values only lose completions on these faults.
- Of 226 recovery decisions, the engine refused 20, all through the identity-evidence rule. On these fault types the thresholds did not separate safe from unsafe choices. The identity rule and the hard constraints did.
- **Limitation.** The sweep covered redesign, reorder, replacement, decoy and delayed render, as pre-registered. It did not include duplicate buttons. Exact score ties happen there, and the earlier ablation showed that removing the margin gives 8 incorrect actions. The flat margin curve therefore does **not** show that the margin is unnecessary. It shows only that these five fault types do not produce near-ties. BreakingWeb did produce near-ties (margins 0.029 to 0.099), and the margin made the engine abstain rather than guess.
- Scores are similarity scores, not probabilities. No calibrated-confidence claim is made.

## Adaptive recovery held-out test (amendment 11, commit `885b4a8`): not adopted

A1F (primary) and A1A2 (comparator) aim to cut the 1 s wait for a missing locator without losing late-rendering elements. Development work is in [ADAPTIVE-DEV.md](ADAPTIVE-DEV.md). Every number below is verified completion on faulted trials, with Wilson 95% intervals. Latency is per trial, in ms. Analysis: `benchmarks/analysis/adaptive.ts`, output in `results/adaptive-decision.json`.

**E1: TraceBench holdout tasks, fresh seeds, 345 trials.**

| | D (current) | A1F | A1A2 | A1 | A2 |
|---|---|---|---|---|---|
| verified | 42/54 [65, 87] | 42/54 [65, 87] | 42/54 [65, 87] | 33/54 [48, 73] | 42/54 [65, 87] |
| delayed render | 9/9 | 9/9 | 9/9 | **0/9** | 9/9 |
| P50 / P95 | 3013 / 5888 | **1516** / 4098 | **1513** / 3619 | 1511 / 3211 | 2990 / 5943 |
| incorrect, duplicate, silent | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 | 0, 0, 0 |

All other conditions were equal across variants: redesign 12/15, reorder 12/12, replacement 3/3, decoy 3/6, duplicate 0/6 (all abstained, no duplicates) and ghost-submit 3/3.

**E2: BreakingWeb, 2 new tasks, 210 trials, modified benchmark.**

| Condition | B | S (Similo) | D | A1F | A1A2 | A1 | A2 |
|---|---|---|---|---|---|---|---|
| clean | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 |
| redesign | 0/6 | 3/6, 3 wrong | 3/6 | 3/6 | 3/6 | 3/6 | 3/6 |
| ambiguous | 0/3 | 3/3 | 0/3 | 0/3 | 0/3 | 0/3 | 0/3 |
| decoy | 0/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 | 6/6 |
| swap | 0/3 | 0/3, 3 wrong | 0/3 | 0/3 | 0/3 | 0/3 | 0/3 |
| delayed | 6/6 | 0/6, 3 wrong | 6/6 | **3/6** | **3/6** | 0/6 | 6/6 |
| faulted total | 6/24 [12, 45] | 12/24 [31, 69] | 15/24 [43, 79] | 12/24 [31, 69] | 12/24 [31, 69] | 9/24 | 15/24 |
| P50 / P95 | 1682 / 8207 | 1411 / 4272 | 1545 / 1855 | 907 / 1614 | 913 / 1683 | 921 / 1148 | 1545 / 1900 |

"Wrong" counts clicks on a decoy, a swapped partner or another order's cancel button, plus wrong-order cancellations found by BreakingWeb's evaluator ("failed at where.symbol"). The delayed condition has no click counter, so this evaluator check is what found Similo's 3 wrong cancellations there. No TracePilot variant made a wrong action, a duplicate or a silent failure.

**Decision under rule 11f.** Both candidates are safe and cut P50 latency by about half (E1) and about 41% (E2). Both fail rule 2 on E2 delayed render: 3/6 against D's 6/6, a deficit larger than the one-trial tolerance. That also makes their E2 total lower than D's (rule 3). **Neither is adopted. The engine stays as it is.** No setting was changed after the runs.

**Why it failed (diagnosis after the decision).** In the delayed cancel task, A1 stops waiting before the MSFT button exists. Recovery then sees the AAPL and GOOGL "Cancel" buttons, which score almost the same (margin 0.008), and abstains as *ambiguous*. Both fallbacks fire only on *insufficient* evidence (low confidence or no candidates), so they never trigger. Abstaining was the safe result, so no wrong order was cancelled. The general lesson: failing over to recovery early exposes look-alike siblings of an element that has not rendered yet. The TraceBench delayed tasks have no look-alike siblings, so the dev data could not show this. Firing the fallback on ambiguity too might fix it, but that would be a new design and would need a new pre-registered test. It was not tried here.

**Comparison with Similo.** On E2, frozen TracePilot (D) verified 15/24 against Similo's 12/24, with 0 wrong actions against Similo's 9 (redesign, swap and delayed render). P50 latency was 1545 against 1411 ms; P95 was 1855 against 4272 ms. Similo was better on ambiguous labels (3/3 against 0/3). There, its XPath and position evidence happened to be correct, while TracePilot abstained. On swap, the same evidence led Similo to the wrong button every time.

## Pre-registered predictions: outcome

| Prediction | Result |
|---|---|
| P0-A: clean, all complete | held |
| P0-A: intervention, B and D complete none, no silent failures | held |
| P0-A: B-retry and D+ complete all, no duplicates | held |
| P0-A: D+ slower than B-retry | **did not hold** (corrected run: D+ faster, for the reason above) |
| P0-B: redesign, B completes none | held |
| P0-B: redesign, S completes more than D | held |
| P0-B: redesign, D abstains on targets with no shared words ("Edit" to "Change") | **did not hold** (TracePilot completed the "Edit" to "Change" task in 3/3 trials; the trial records do not store which features decided it. The abstentions came from a lexical tie in another task.) |
| P0-B: decoy, S may click a decoy | **did not hold** (0 decoy clicks) |
| K1: clean, D and D-C1 complete all | held |
| K1: redesign, D-C1 recovers where D fails on no-shared-word renames | **did not hold** (6/9 for both) |
| K1: swap, D-C1 clicks the target or abstains, never the partner | held (6/6, 0 partner clicks) |
| K2: no change on reorder, delayed, ghost-submit | **did not hold** on delayed (11/15 against 12/15, see the note above) |
| K2: redesign and decoy, D-C1 equal or better | held (equal) |

## Bugs found during this work

| Bug | Effect | Fixed in |
|---|---|---|
| Strings passed to `locator.evaluate` are not called | The engine's select-by-label verification never ran (no published result changed); Similo capture stored nothing, which voided the first P0-B run | `d46206b`, with tests that fail on the old code |
| Three recorded locators in a task contract did not exist | TracePilot recovered them silently; recovery counts inflated | amendment 2 |
| BreakingWeb backend memory grows about 10 MB per session | Killed by the kernel after about 600 sessions; that P0-B run was discarded | restart before each run (REPRODUCE.md) |

## Comparison with related systems

| | TracePilot | Similo | Healenium | Stagehand | WAREX |
|---|---|---|---|---|---|
| Purpose | Action reliability runtime | Locate an element after a page change | Self-healing for Selenium tests | LLM browser actions (`act`, `observe`, `extract`) | Reliability evaluation of web agents |
| Uses an LLM | No | No | No (described as ML-based) | Yes | Evaluates LLM agents |
| Abstains when ambiguous | Yes (threshold, margin) | No (always the best score) | Not documented | Not documented | n/a |
| Verifies the outcome of an action | Yes (postconditions) | No | Not documented | Not documented | n/a |
| Side-effect policy for writes | Yes | No | No | Not documented | n/a |
| Measured here | P0-A, P0-B | P0-B (port) | No | No | No (no public code found) |

Sources: the projects' repositories and the WAREX paper (arXiv 2510.03285). Similo was ported from the reference code, because the repository has no license and its harness is tied to its own dataset. Healenium needs Selenium, a proxy and Postgres; it was not integrated. Stagehand and an LLM agent with and without TracePilot are planned for P1.

## Threats to validity

- Six tasks, chosen by a pre-registered rule, but still six. The intervals are wide.
- Scripted replay removes the agent's own reasoning. An LLM agent may recover from the same faults without help.
- The P0-B faults and labels were chosen by TracePilot's authors. They were written before any P0-B trial, but they are still ours.
- The Similo port may differ from the original in details such as visibility, scrolling and rounding. Its unit tests check the documented properties, not equality with the Java output.
- All runs were local. Steel-backed runs may differ in latency, not in correctness, because the faults act in the page and on the BreakingWeb server.
- BreakingWeb's health fingerprint changed after a backend restart (`dd85e8eae672` to `2fa0d3a59f5a`) with the same git commit. Both are recorded in `env.json`.

## Reproduce

See [REPRODUCE.md](REPRODUCE.md).
