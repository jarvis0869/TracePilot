# TracePilot: research report

> This is the release branch. It contains only adopted features. The experiments, their code and raw trials are on the branch [`experimental/external-validation`](https://github.com/jarvis0869/TracePilot/tree/experimental/external-validation/).

**Question.** Can a runtime layer make browser-agent actions recover from page changes and failed writes *without* making wrong actions, duplicate side effects or silent failures? And what does that safety cost in completion and latency?

**Short answer.** Across every experiment in this report (TraceBench, its ablation and held-out runs, the calibration sweep and five BreakingWeb tests; about 3,300 trials, including ablated and experimental variants), the adopted runtime made **0 wrong actions, 0 duplicate side effects and 0 silent failures**. It completed more faulted tasks than locator-based baselines. It completed fewer than a blind retry on BreakingWeb's uncommitted-write faults, and fewer than Similo when only position evidence could identify the target. Its main costs are abstention and about 1 s of extra latency per recovery. Nine candidate improvements were tested; none was adopted under the rules fixed before each test.

Every number in this report comes from published `trials.jsonl` files and can be rebuilt with the commands in [docs/external/REPRODUCE.md](https://github.com/jarvis0869/TracePilot/blob/experimental/external-validation/docs/external/REPRODUCE.md). The detailed results, with every table, are in [docs/external/RESULTS.md](https://github.com/jarvis0869/TracePilot/blob/experimental/external-validation/docs/external/RESULTS.md). The design is explained in [ENGINEERING_GUIDE.md](ENGINEERING_GUIDE.md).

## 1. What is adopted, rejected and exploratory

| | Feature | Evidence |
|---|---|---|
| **Adopted** (release, `main`) | Action contracts, 14-state machine, failure classification with dispatch tracking | all experiments |
| | Fingerprint recovery: hard constraints, weighted similarity, identity-evidence rule, margin rule, abstention | TraceBench standard and ablation; calibration |
| | Side-effect policy: never repeat a write that may have happened | ablation: removing it gives 6 duplicates |
| | Postcondition verification | ablation: removing it gives 12 silent failures |
| | Defaults minScore 0.55, minMargin 0.10, side-effect bonus 0.10 | calibration sweep, amendments 9 and 10 |
| | Select-by-label verification fix | bug fix with regression test |
| **Exploratory** (branch only) | Verified-absence retry (D+) | P0-A: 30/30, no duplicates; no confirmatory test |
| **Rejected** (branch only, off by default) | C1 context features | amendment 7: failed non-inferiority |
| | C2 scaled run budget | loosens a safety limit; not approved |
| | C3 single settle wait | amendment 6: lost 5 delayed-render trials |
| | A1, A1F, A1A2 adaptive resolve | amendment 11: lost delayed-render trials on new tasks |
| **Not built** | Progressive ranking, fingerprint cache, visual evidence stage | profiling showed no measurable gain possible |
| **Pending** | LLM-agent comparison | pre-registered (amendment 8); needs an API key; $0 spent |

## 2. Method

- **Strategies.** A: CSS selectors. B: Playwright role and label locators (B-retry adds a blind retry). S: Similo, a clean-room port of the published algorithm. D: TracePilot. Suffixes are experimental options.
- **Benchmarks.** TraceBench, a local fault-injection site with server-side ground truth (8 tasks, 10 fault types, seeded). BreakingWeb, a third-party benchmark with its own evaluator: once with its own faults (P0-A), and then with TraceBench-style DOM faults injected by a browser init script (a modified benchmark).
- **Ground truth.** It is never visible to the runtime. Metrics: verified completion (the effect happened), confirmed completion (the runtime also reported success), wrong actions, duplicates, silent failures, abstentions and P50/P95 latency. Intervals are Wilson 95%.
- **Discipline.** Tasks are split into dev and holdout; every confirmatory run uses fresh seeds and new tasks. Hypotheses, metrics and adoption rules were pre-registered before each run (11 dated amendments). Discarded runs are kept and explained.

## 3. Results

### 3.1 TraceBench (commit `190bd27`, 90 faulted trials per strategy)

| Strategy | Confirmed [95% CI] | Verified | Wrong | Duplicate | Silent | P50 / P95 ms |
|---|---|---|---|---|---|---|
| A: CSS selectors | 18/90 [13, 29] | 24/90 | 0 | 0 | 0 | 5083 / 5161 |
| B: role/label locators | 36/90 [30, 50] | 42/90 | 0 | 0 | 0 | 2004 / 5209 |
| D: TracePilot | **59/90 [55, 75]** | 65/90 | 0 | 0 | 0 | 3044 / 5885 |

Ablation (102 faulted trials per variant): without contextual constraints, 12 wrong actions; without the margin rule, 8 wrong actions and 8 silent failures; without postconditions, 12 silent failures; without the side-effect policy, 6 duplicates. Every safeguard costs some completion and prevents one class of error.

### 3.2 BreakingWeb

| Test | Trials | Main finding |
|---|---|---|
| P0-A: BreakingWeb's own write faults | 240 | D 0/30 faulted (25 abstentions); B-retry 30/30; D+ (verified-absence retry) 30/30. Every BreakingWeb write fault is uncommitted, so blind retry is safe *there*. No duplicates anywhere. |
| P0-B: DOM faults | 162 | Redesign: S 18/18, D 12/18, B 0/18. Decoy: S and D 18/18. 0 wrong actions. |
| H2: held-out redesign | 216 | C1 reached 12/12 against frozen D's 3/12, but C1+C3 was rejected on TraceBench (H1). |
| K1: C1 confirmatory, with swapped buttons | 132 | D-C1 decoy 9/9 against D 3/9; swap 6/6 for both. **Similo clicked the swapped button 3/3 times and reported success twice.** |
| E2: adaptive recovery, new tasks | 210 | D 15/24 [43, 79] with 0 wrong; S 12/24 with **9 wrong actions**; A1F and A1A2 12/24. |

**TracePilot against Similo, across K1 and E2.** Similo completed more where its XPath and position evidence was still correct (redesign, ambiguous labels). Where that evidence pointed at the wrong element (swapped buttons, a late-rendering target with look-alike siblings), it made 12 wrong actions, 2 of them reported as successes. TracePilot made none: it abstained instead.

### 3.3 Calibration (amendments 9 and 10)

Exact offline replay of a minScore × minMargin grid. The default is the most permissive point of a plateau (holdout 65/75, [77, 93]). No setting produced a wrong action on the five tested fault types. The identity rule, not the thresholds, caused every refusal. Duplicate buttons were not in the sweep.

### 3.4 Latency and adaptive recovery (amendment 11)

Profiling: 69% of a recovered action's time is the 1000 ms wait for a missing locator. Ranking takes under 1 ms.

| | D | A1F | A1A2 | A1 |
|---|---|---|---|---|
| E1 (TraceBench holdout) verified | 42/54 | 42/54 | 42/54 | 33/54 |
| E1 P50 / P95 ms | 3013 / 5888 | **1516** / 4098 | **1513** / 3619 | 1511 / 3211 |
| E2 (BreakingWeb) verified | 15/24 | 12/24 | 12/24 | 9/24 |
| E2 delayed render | 6/6 | **3/6** | **3/6** | 0/6 |

Both candidates halved median latency safely, but lost delayed-render trials on a task with look-alike siblings: early failover found the siblings, and ranking abstained as ambiguous. Not adopted.

## 4. Negative results, stated plainly

1. On BreakingWeb's own faults, the frozen runtime completed nothing that a blind retry completed. Its write policy is built for faults where retrying is dangerous, and BreakingWeb has none of those.
2. Similo beat TracePilot on redesign (P0-B, K1) and ambiguous labels (E2).
3. C1 helped on decoys and redesign but failed its pre-registered rule by one delayed-render trial. An exploratory repeat suggests timing noise, but the rule was applied as written.
4. C3, A1, A1F and A1A2 all lost delayed-render trials. Every attempt to shorten the waits so far has broken late rendering.
5. Identical duplicate buttons are never completed: TracePilot abstains in all of them.
6. Seven harness or engine bugs were found during validation. Three runs were discarded and disclosed.

## 5. Threats to validity

- **Synthetic and modified benchmarks.** TraceBench is our own site. The BreakingWeb DOM faults are injected by us. Only P0-A uses BreakingWeb unchanged.
- **Small cells.** 3 to 15 trials per condition. Wilson intervals are wide, and only large differences are meaningful.
- **Timing.** Delayed-render outcomes depend on wall-clock races. Seeds fix the faults, not the timing.
- **Scripted agent.** Actions are replayed from contracts, not chosen by an LLM. The LLM comparison is pending.
- **Similo port.** Clean room, from the paper. Not the authors' code.
- **One machine.** 2 CPUs, local Chromium 158. No benchmark in this report ran on Steel cloud browsers; `docs/STEEL.md` gives the commands to do so.

## 6. Reproduce

See [docs/external/REPRODUCE.md](https://github.com/jarvis0869/TracePilot/blob/experimental/external-validation/docs/external/REPRODUCE.md). In short: `pnpm install`, `pnpm test`, `pnpm benchmark:standard`, `pnpm benchmark:report`. External tests need a local BreakingWeb checkout at commit `2de1598`, restarted before each run. `pnpm external:summary` rebuilds the dashboard data, and `pnpm adaptive:decision` re-applies the amendment 11 rule.

## 7. AI assistance

This project was developed with AI assistance (Claude, Anthropic). Every result was produced by running the code in this repository. The author set the goals, approved the experiments and fixed the adoption decisions that the pre-registration records.
