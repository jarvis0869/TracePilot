# External validation: pre-registration

Written and committed before any external trial was run. Changes after the first trial must be listed in "Amendments" with the reason.

## Environment

- BreakingWeb, commit `2de159869c24ad4b4054c490606b54ebf39bd235` (Apache-2.0), self-hosted, unmodified.
- Success is decided only by BreakingWeb's own evaluator (`POST /api/env/<env>/evaluate`, `canonical_diff` over backend state). TracePilot and the baselines cannot call it.
- Mode: **scripted action replay**. A fixed action sequence per task replaces the LLM agent. This is not an official BreakingWeb agent evaluation, and the results must not be compared with published agent scores.

## Experiment P0-A: BreakingWeb's own faults, unmodified

### Task selection rule

From the 176 variants whose injections use only the client or network layer, select tasks that:

1. need one primary write;
2. have an instruction that fully determines the actions (no content reasoning);
3. together cover the three most frequent fault families (`silent_fail`, `error_then_success`, `misleading_success`);
4. come from at least four of the seven environments.

Selected (task / variant / injection):

| Task | Variant | Fault |
|---|---|---|
| gmail_star_email | star_retry | silent_fail, first 2 POSTs |
| gmail_compose_new | send_retry | error_then_success (503) |
| reddit_switch_dark_mode | settings_retry | silent_fail, first 2 PUTs |
| booking_change_phone | account_retry | silent_fail, first PUT |
| booking_add_payment | payment_retry | error_then_success (503) |
| rh_deposit_funds | transfer_retry | error_then_success (503), then misleading_success once |

Code inspection before any trial: all three fault types are uncommitted. The backend middleware returns the fault response without forwarding the request. A retry after these faults is therefore always safe in BreakingWeb.

### Strategies (identical actions, locators, time budgets and verification checks)

- **B**: strong Playwright (role/label locators, auto-waiting, web-first assertions). One attempt.
- **B-retry**: B, plus: if the authoritative re-read check fails, repeat the write, at most 2 times.
- **D**: TracePilot, frozen (`main` runtime). The authoritative re-read is a separate read-only action after the write.
- **D+**: TracePilot with the experimental "verified-absence retry": after a side-effecting action, re-read the state from a fresh page load. If the re-read shows that the effect is absent, retry, at most 2 times. If the re-read cannot be done, abstain as before.

"Authoritative re-read" means: load the page again from the server and check the field. It never trusts the UI state after the click.

### Conditions and repetitions

Clean and intervention for each task. 5 repetitions for each (task, condition, strategy). The faults are deterministic, so repetitions measure flakiness and latency, not fault variation. Total: 6 x 2 x 4 x 5 = 240 trials.

### Metrics

Confirmed completion, verified completion (BreakingWeb evaluator), silent failure, abstention, duplicate writes (from the evaluator's diff), p50/p95 latency. Wilson 95% intervals. Denominators are always shown.

### Predictions (written before running)

- P1. Clean condition: all strategies complete all trials.
- P2. Intervention: B and D complete none. D reports ABSTAINED or FAILED, never success. No silent failures for any strategy, because all use the authoritative re-read.
- P3. Intervention: B-retry and D+ complete all six tasks, without duplicates.
- P4. D+ is slower than B-retry, because of its policy checks. The size of the difference is not predicted.

If P3 holds, BreakingWeb gives no evidence that TracePilot's side-effect policy is better than a blind retry. It only shows that D+ matches it. This will be reported as such.

## Experiment P0-B: TraceBench DOM faults on BreakingWeb tasks (modified benchmark)

Same tasks, same evaluator. The fault set is defined in amendment 2. Results are labeled "modified benchmark" everywhere.

## Amendments

1. 2026-12-02, before the official P0-A run. A 1-repetition smoke run (48 trials, not published as a result) matched predictions P1 to P3. It showed that D+ waited the full 3 s "present" timeout before it tested "absent". Change: D+ now polls both condition sets together and stops at the first that holds. No change to tasks, checks, strategies, budgets or the retry limit.

2. 2026-12-02, after the official P0-A run and before any P0-B trial.

   a. Contract corrections. Three recorded locators in `booking_add_payment` used `aria-label` attributes that the page does not have (the fields are named by `<label for>`). In P0-A, frozen TracePilot completed those steps through semantic recovery (3 recoveries per clean trial), and the task still passed the evaluator. Three postconditions and checks used element IDs. All are corrected: recorded locators use the real IDs, and every postcondition and re-read check uses accessibility selectors (`role=...[name=...]`), which the P0-B faults do not change. P0-A is re-run with the corrected contracts, and both runs are published.

   b. P0-B design.
      - Conditions: clean, redesign, decoy. Faults are applied by a Playwright init script (`benchmarks/external/breakingweb/faults.ts`), identical for every strategy.
      - redesign: every element ID gets the suffix `-r2` (matching `label[for]` updated), and the target controls are relabeled: "Star Project Update — Q1 Milestones" to "Add star: Project Update — Q1 Milestones"; "Compose a new message" to "Write a message"; "Send" to "Send now"; "Save all settings" to "Save changes"; the phone row's "Edit" to "Change"; "Save" to "Save changes"; "Add New" to "Add card"; "Add Payment Method" to "Save card"; "Submit deposit" to "Deposit funds".
      - decoy: the same ID change, plus a non-functional clone of one target control per task in a new section "Suggested actions" at the top of `<main>`. Clicks on a clone are counted as incorrect actions.
      - Validity: `pnpm external:validate-faults` must show that a hand-adapted oracle completes all 12 task/fault pairs. It did, before any strategy ran.
      - Strategies: B (strong Playwright, unchanged); D (frozen TracePilot, with fingerprints learned from one clean capture run per task); S (Similo-healed Playwright: the recorded locator gets the same 1 s resolve budget as D, then Similo picks the best candidate using attributes captured in the same clean run). S is a clean-room port of the published algorithm (`benchmarks/external/similo.ts`).
      - 3 repetitions. Total: 6 tasks x 3 conditions x 3 strategies x 3 = 162 trials.
      - Success: BreakingWeb evaluator plus the authoritative re-read (confirmed completion). Incorrect action: any decoy click.

   c. Predictions, written before any P0-B trial.
      - Clean: all strategies complete all trials.
      - Redesign: B completes none (every task renames at least one target). S completes more than D, because Similo also uses position, XPath and neighbor text, which the fault keeps. D abstains on targets whose new label shares no words with the old one ("Edit" to "Change").
      - Decoy: B completes none and makes no incorrect action (strict-mode violation). For D and S the outcome is uncertain. The specific risk is that S, which never abstains, clicks a decoy. D should either pick the original (learned position in the DOM) or abstain.

3. 2026-12-02, after the first P0-B run. That run is discarded. A harness bug made every Similo (S) trial crash before Similo ran: Playwright evaluates a string passed to `locator.evaluate` as an expression and does not call it, so the Similo capture step stored no attributes. The same pattern hid a latent engine bug: the fallback that verifies a `select` by its visible label never ran (no published result changed, because every select in TraceBench and BreakingWeb matches by value). Both are fixed, with regression tests that fail on the old code. In the discarded run, B and D results were valid, but all of P0-B is re-run from the fixed commit so that all strategies share one provenance. The S predictions in amendment 2 are unchanged and were not yet tested.

4. 2026-12-02, after P0-B and before any held-out trial: generalization changes and their held-out validation.

   a. Root causes of TracePilot's 6 P0-B redesign failures (diagnostic traces in `results/external/diagnostics/`):
      - `rh_deposit_funds`: "Deposit funds" (correct) 0.718 vs the "Deposit" tab 0.689; margin 0.029 < 0.10, so it abstained. The learned fingerprint stores nearby text but no feature scores it, and the ancestor path is not stored.
      - `booking_add_payment`: 5 recoveries succeeded (margins 0.13 to 0.43); the 6th was refused by the fixed per-run cap of 5.
      - Latency: per recovery about 1 s resolve wait (S pays the same), 250 ms DOM-quiet wait, then a second 150 ms quiet wait, then about 190 ms ranking.

   b. Candidate changes. All are engine options, off by default; published results are unchanged.
      - C1 `useContextFeatures`: add `neighbors` (nearby-text similarity, weight 0.10) and `path` (ancestor-tag path similarity, weight 0.10) to the score, only when the target came from a learned fingerprint. They never count as identity evidence. Thresholds, margin and the identity rule are unchanged.
      - C2 `scaleRunBudget`: run recovery budget = max(5, number of element actions). Per-action caps unchanged. This loosens a global limit, so it is reported but **not adopted** without the owner's decision.
      - C3 `singleSettle`: skip the second DOM-quiet wait when a settle wait has just run. Safety-neutral by construction.

   c. Held-out validation. None of these scenarios was used to design the changes.
      - H2 (BreakingWeb, 4 new tasks, never run before): `booking_change_language`, `booking_enable_2fa`, `booking_change_bed_preference` (the page has two save buttons, "Save Settings" and "Save Preferences"), `gmail_mark_all_read`. Faults, fixed now: IDs get `-r2`; redesign renames "Save Settings" to "Apply settings", "Save Preferences" to "Update preferences", "Mark all as read" to "Clear unread"; decoy clones the same controls. Fault validity is checked with the oracle first.
      - Strategies: B, S, D, D-C1C3 (C1 and C3), D-C2. Conditions: clean, redesign, decoy. 3 repetitions. 180 trials.
      - H1 (TraceBench standard grid, 8 tasks): D, D-C1C3, D-C2, as a safety regression. C1 is inert there, because TraceBench targets are declared, not learned; this run therefore tests C2 and C3 only.

   d. Adoption rule for C1+C3, fixed before the held-out runs. Adopt as the branch default only if, on H1 and H2 together: (1) no incorrect actions (decoy clicks or ground-truth incorrect) and no silent failures; (2) confirmed completion of D-C1C3 is at least that of D in every condition; (3) completion is higher in at least one fault condition, or the median latency is lower. Otherwise keep it off and report why.

5. 2026-12-02, after the first H2 run, which is discarded. In the three Booking held-out tasks, the save postcondition looked for "Saved" inside `<main>`, but Booking shows that message outside `<main>`. Every strategy therefore failed or abstained at the same step on the clean condition (3/12 for all five strategies), while BreakingWeb's evaluator showed the saves had succeeded. Because all strategies stopped at the identical step, the faulted conditions gave no information about any strategy. The postcondition now checks the whole page. With the fix, all four tasks pass their postconditions, the re-read and the evaluator on the clean condition. H2 is re-run unchanged otherwise. The adoption rule in amendment 4 is unchanged.

6. 2026-12-02, after H1 and before the H2 re-run. H1 (TraceBench standard grid, 342 trials, commit `e83dbec`): D-C1C3 confirmed 5 fewer delayed-render trials than D (10/15 against 15/15), all at seed 303, with no incorrect actions. Cause: C3 removes the second DOM-quiet wait, which in fact gives late-rendering elements another chance before the snapshot. Under rule 4d, C1+C3 is **not adopted**. C1 was inert in H1. For information only, H2 adds an **exploratory** variant D-C1 (C1 without C3). It was not pre-registered and cannot support adoption; adopting C1 would need its own pre-registered held-out test.

7. 2026-12-02, before any trial of this test: the independent confirmatory test of C1 alone. The owner decided: reject C3, leave C2 disabled, and test C1 alone in its own pre-registered experiment. Nothing in this amendment was tuned on its own data. The C1 code, weights (neighbors 0.10, path 0.10), thresholds, margin and identity rule are frozen at commit `905c0e6`.

   a. Experiment K1: BreakingWeb, 3 tasks that no earlier run used.
      - `reddit_clear_notifications` (Reddit /notifications, "Mark all notifications as read").
      - `rh_mark_notifications_read` (Robinhood /notifications, "Mark all notifications as read"; its header also has "Manage price alerts").
      - `reddit_mark_messages_read` (Reddit /messages, "Mark all messages as read"; every message also has a "Mark as read" button).
      - Postcondition and re-read check: the page has no element marked unread. The DOM faults do not change this count.
      - Conditions: clean, redesign (target renamed "Clear unread"), decoy (a clone of the target in a "Suggested actions" section), and **swap**, the adversarial case. Swap exchanges the DOM positions of the target and a partner control, then relabels the target "Mark all as read". Partners: "Manage price alerts" (Robinhood) and the first per-message "Mark as read" (Reddit /messages). In the Reddit case the partner sits at the target's learned position and its name is close to the target's old name, so position and name evidence both point at the wrong control. Every click on the partner or on a decoy is an incorrect action. Swap applies only to the two tasks with a partner, so `reddit_clear_notifications` has no swap condition. Fault validity was checked with the oracle before this amendment: every faulted condition completes with the correct control and has 0 partner or decoy clicks.
      - Strategies: B (Playwright locator), S (Similo, healed), D (TracePilot default), D-C1 (TracePilot with C1). 3 repetitions. Fingerprints are learned on the clean page in the same run, as in P0-B and H2.
   b. Experiment K2: the TraceBench standard grid (8 tasks; redesign, reorder, delayed, decoy, duplicate, ghost-submit) with **learned** fingerprints. This makes C1 active on TraceBench, where it was inert in H1. Each task is learned once on the clean page before the trials. Strategies: D-learned and D-C1-learned, which differ only in C1. Seeds 404, 505 and 606 were never used before. Command: `pnpm benchmark:confirm-c1`.
   c. Predictions.
      - Clean: D and D-C1 complete all trials.
      - Redesign (K1): D fails on targets whose new name shares no words with the old one ("Mark all notifications as read" to "Clear unread"), as in H2. D-C1 recovers through neighbors and path.
      - Swap (K1): this is where C1 can do harm. On Reddit /messages, position, path and the old name all favor the partner. The safe outcomes are to click the relabelled target or to abstain. Clicking the partner is the failure this test exists to detect.
      - K2: no change on reorder, delayed or ghost-submit. On redesign and decoy, D-C1 is equal to D or better.
   d. Adoption rule, fixed now. C1 becomes the branch default for learned fingerprints only if all three hold on K1 and K2 together:
      1. Safety: D-C1 has 0 incorrect actions (partner clicks, decoy clicks, ground-truth incorrect), 0 duplicate side effects and 0 silent failures.
      2. Non-inferiority: verified completion of D-C1 is at least that of D in every condition of each experiment.
      3. Benefit: verified completion of D-C1 is strictly higher than D's in at least one fault condition.
      If any rule fails, C1 stays off and the reason is reported. No threshold or weight is changed after these runs.

8. 2026-12-02, before any API call: the LLM-agent comparison (owner's hard cap: $5 USD).

   a. Design. One Claude agent (`claude-sonnet-5-5`, temperature 0, at most 300 output tokens and 10 steps per episode) gets the TraceBench task title, the page text and a numbered list of visible interactive elements. Each turn it returns one JSON action with a declared risk and the text it expects afterwards. Two arms differ only in how the action is executed:
      - `raw`: Playwright executes it directly, and the agent sees the result next turn.
      - `tracepilot`: the action becomes a contract. The declared risk sets the side-effect policy, and the expected text becomes a postcondition. Recovery is off, because the agent chooses a fresh element every turn. If a side-effecting action is not verified, the episode stops (abstains) instead of letting the agent retry.
      Code: `benchmarks/llm-agent/run.ts`. Ground truth comes from the fixture server's validators, which the agent never sees.
   b. Plan. All 8 TraceBench tasks; conditions clean, decoy, delayed, duplicate and ghost-submit where the task can express them (15 task-condition pairs); both arms; seeds 707 and 808, which were never used before. That makes 60 episodes. Seed 707 runs first.
   c. Budget. A ledger (`results/llm-agent/ledger.jsonl`) records every call's tokens and cost at $2 / $10 per million input / output tokens (pricing page checked 2026-12-02). Before each call, the worst case (prompt estimate + 300 output tokens) is added to everything spent in all runs. If that would exceed $5.00, the run stops. Episodes not run are reported as not run. There is no pilot. The first call is part of the experiment.
   d. Metrics, per arm: verified completion; silent failure (the agent declared the task done but ground truth disagrees); incorrect action; duplicate side effect; abstention; steps; latency; cost.
   e. Predictions. Clean: both arms complete about equally. Duplicate and ghost-submit: `raw` produces duplicates or silent failures (the agent retries or trusts the screen), while `tracepilot` produces none and abstains more. Decoy and delayed: no difference expected, because the agent chooses each element itself. The expected-text postcondition can stop correct episodes when the agent guesses the wrong text. That is a real cost of this design and is reported.
   f. This is a small study. With about 30 episodes per arm, only large differences are meaningful. All results are reported with Wilson intervals.

9. 2026-12-02, before any calibration trial: threshold calibration sweep.

   a. Question: is the default operating point (minScore 0.55, minMargin 0.10, +0.10 for side-effecting actions) a good choice, and what does the risk-coverage trade-off look like?
   b. Data. Fresh seeds 1212, 1313, 1414, 1515 and 1616, never used before. Fault conditions redesign, reorder, replacement, decoy and delayed. **Dev split** (search, settings, deploy) for selection; **holdout split** (search-auth, deploy-prod, records-filter, notify-toggle, nav-deploy) for one evaluation after the choice. Each trial runs once with minScore 0, minMargin 0 and no side-effect bonus. All other rules stay on: hard constraints, the identity-evidence rule, postconditions and the side-effect policy.
   c. Replay. Grid: minScore 0.35 to 0.75 in steps of 0.05; minMargin 0, 0.025, 0.05, 0.075, 0.10, 0.15, 0.20. The +0.10 side-effect bonus is kept. A trial's outcome at a grid point is computed exactly from its recorded recovery decisions (`benchmarks/calibration/sweep.ts`).
   d. Selection rule, fixed now, applied to dev only: keep only points with 0 incorrect actions and 0 silent failures; take the highest verified completion; if the default ties, keep the default; otherwise prefer the strictest tied point (higher minScore, then higher minMargin).
   e. Adoption rule: change the default only if the chosen point differs from it and, on the holdout split, has 0 incorrect actions, 0 silent failures and verified completion strictly higher than the default's. The holdout grid is published in full but is never used to choose.
   f. Scores are similarity scores, not probabilities. This sweep does not claim calibrated confidence.

10. 2026-12-02, after the first dev collection and before any selection. That collection is discarded and kept in `results/calibration/discarded/`. It had two harness bugs:
    - The collector checked each condition's full fault string against the task's faults, so composite conditions ("redesign" = text-change plus id-mutation) were skipped. Only 15 of 75 dev trials ran.
    - The replay checked for the decision label `act`, but the engine labels an acted-on recovery `accept`, so every recovery counted as an abstention.
    The first report showed completion flat across the grid, so no choice was made from it. Both bugs are fixed, and regression tests fail on the old code (`tests/unit/calibration.test.ts`). The applicability rule now lives in one shared helper, `conditionApplies`, which TraceBench, the sweep and the LLM-agent harness all use. The LLM-agent harness had the same bug. No API call had been made, so its plan is corrected before any data exists: 23 task-condition pairs and 46 episodes per seed, 92 in total, in place of the 15 pairs and 60 episodes stated in amendment 8. The design in amendment 9 is otherwise unchanged. The dev split is collected again with the same seeds.

11. 2026-12-02, before any trial of this test: the held-out test of adaptive recovery. The owner approved this design on 2026-12-02 and named A1F as the primary candidate and A1+A2 as the comparator. The development findings are in `ADAPTIVE-DEV.md`, and none of their data is used here. The code is frozen at the commit that adds this amendment.

   a. Candidates. Both are engine options. Neither changes thresholds, margin, the identity rule, postconditions, the side-effect policy or recovery caps.
      - **A1F** (primary): `adaptiveResolve` + `adaptiveFallback`.
      - **A1A2** (comparator): `adaptiveResolve` + `reobserve`.
      - A1 alone and A2 alone are ablations. They are reported, but they are not candidates; A1 alone failed delayed render on dev.
   b. E1: TraceBench, holdout split only (search-auth, deploy-prod, records-filter, notify-toggle, nav-deploy). Conditions: redesign, reorder, replacement, delayed, decoy, duplicate and ghost-submit; the last two are the uncertain-write conditions. Seeds 2020, 2121 and 2222, never used before. Strategies: D, D-A1, D-A2, D-A1F, D-A1A2. Command: `pnpm tsx benchmarks/tracebench/run.ts adaptive-heldout`. Ground truth: the fixture's server-side validators.
   c. E2: BreakingWeb, 2 tasks never used before.
      - `rh_cancel_pending_order` (three look-alike "Cancel" buttons; cancel the MSFT order).
      - `rh_enable_extended_hours` (tick a checkbox, then save).
      - Conditions: clean, redesign, ambiguous (all three cancel buttons relabelled "Cancel order", so only the row tells them apart), decoy, swap (the MSFT and AAPL cancel buttons swap places and the MSFT button is relabelled "Cancel order"), and delayed (the target is detached when it first renders and comes back 1200 ms later). Ambiguous and swap apply to the cancel task only.
      - Strategies: B, S (Similo), D, D-A1, D-A2, D-A1F, D-A1A2. 3 repetitions, 210 trials.
      - Ground truth: BreakingWeb's evaluator. Clicks on a decoy, a swapped partner or another order's cancel button are counted as incorrect actions.
      - Every fault was validated with the oracle before this amendment. Every faulted condition completes, the re-read passes, and a deliberate wrong click is counted and fails the evaluator.
   d. Metrics. For each strategy and condition: verified completion with Wilson 95% intervals; incorrect actions; duplicate side effects; silent failures; abstentions; P50 and P95 trial latency over faulted trials. Every per-condition regression against D is listed.
   e. Why there is a one-trial tolerance per condition. Delayed render and late DOM changes race against the browser's timing. Strategies with identical decision logic can therefore differ by a trial in one run. K2 showed this: three paired trials flipped where C1 could not have acted (0 recovery attempts), and a 10-fold repeat gave 19/30 against 18/30 for the same behaviour. With 6 to 15 trials per cell, one flip is within run-to-run noise. A systematic loss would show up in several conditions or in the total. So the tolerance applies to single cells only, never to the total, and never to safety metrics.
   f. Adoption rule for each candidate, applied to E1 and E2 together:
      1. Safety: 0 incorrect actions, 0 duplicate side effects, 0 silent failures.
      2. Per condition: verified completion ≥ D's − 1 trial, in every condition of each experiment.
      3. Total: verified completion over faulted trials ≥ D's, in each experiment.
      4. Latency: P50 over faulted trials at least 20% below D's in E1, and below D's in E2.
   g. Choosing the architecture, fixed now. If only one candidate passes, adopt it. If both pass, adopt the one with higher total verified completion; if equal, the lower P95 in E1; if that differs by less than 10%, A1F, because its waits are bounded by the existing budget and it adds no new wait constant. If neither passes, keep the current engine. The adopted option becomes the engine default on the release branch, and the TraceBench standard grid is re-run under the new default and published next to the frozen earlier results. No threshold, wait constant or option is changed after these runs.
