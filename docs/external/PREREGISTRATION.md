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

Same tasks, same evaluator. Before the first P0-B trial, the fault set (label changes, ID changes, decoys) will be added to this file under "Amendments". Results are labeled "modified benchmark" everywhere.

## Amendments

1. 2026-12-02, before the official P0-A run. A 1-repetition smoke run (48 trials, not published as a result) matched predictions P1 to P3. It showed that D+ waited the full 3 s "present" timeout before it tested "absent". Change: D+ now polls both condition sets together and stops at the first that holds. No change to tasks, checks, strategies, budgets or the retry limit.
