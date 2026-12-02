# TracePilot engineering guide

This guide explains every part of TracePilot: what it does, how it works, the mathematics behind it, why each design decision was made, and what each decision costs. It is written so that you can rebuild the system from the text and defend each choice in a technical interview.

Status labels are used throughout:

- **Adopted**: in the stable release (`main`) and on by default.
- **Rejected**: built and tested under a pre-registered rule, then not adopted. The code stays on the branch `experimental/external-validation`, off by default, so the experiment can be re-run.
- **Exploratory**: built and measured, but never through a confirmatory test.

---

## 1. The problem

A browser agent (a script or an LLM) acts on web pages: click, type, choose, submit. Pages change. A button gets a new label, an element renders late, a dialog covers the page, a "suggested" duplicate appears, or a submit request is lost. A plain automation script then fails in one of three ways:

1. **Loud failure.** The locator matches nothing and the script stops. This is annoying but safe.
2. **Wrong action.** The script, or a "self-healing" tool, clicks a different element that looks similar. This is dangerous: the agent changes the wrong thing.
3. **Silent failure or duplicate.** The script clicks submit, does not see a confirmation, and either reports success anyway or clicks again. The result is a missing write or a duplicate write.

TracePilot is a runtime between the agent and the browser. Its goal is narrow: **when something goes wrong, recover if the evidence is strong; otherwise stop and say so.** It optimizes for verified completion *subject to* zero wrong actions, zero duplicate side effects and zero silent failures. When those goals conflict, safety wins.

## 2. Architecture

```
agent / workflow (JSON or TypeScript)
        │  ActionContract[]
        ▼
packages/core      engine.ts      explicit state machine per action
                   contract.ts    Zod schemas for contracts and conditions
                   classify.ts    failure classification, DOM-quiet waits
                   conditions.ts  pre/postcondition checks
                   trace.ts       JSON traces of every transition
packages/recovery  fingerprint.ts in-page element snapshot
                   similarity.ts  string similarity primitives
                   rank.ts        hard constraints, scoring, decision rule
packages/policy    side-effect policy and recovery budgets
packages/steel     local Chrome and Steel cloud browser providers
apps/fixtures      fault-injection site with server-side ground truth
apps/server        dashboard API; apps/dashboard: static UI
benchmarks/        TraceBench, external (BreakingWeb, Similo), calibration, analysis
```

Each package has one job. The engine never reads ground truth. The fixture server records ground truth, and only the evaluator reads it, through a secret token.

## 3. Action contracts

Every action is a contract (`packages/core/src/contract.ts`), validated with Zod:

| Field | Meaning |
|---|---|
| `type` | navigate, click, fill, select, read, assert |
| `locator` | preferred Playwright selector, tried first |
| `target` | semantic description: role, accessible name, label, container, test id, id, name attribute |
| `risk` | `read-only`, `idempotent` or `side-effecting` |
| `preconditions` / `postconditions` | checks on live state: url, visible, hidden, text, value, count |
| `retry` | `allowRecovery` (default true), `maxRecoveries` (default 1, hard cap 3) |
| `timeoutMs` | per-action budget (default 10 s) |

**Why contracts.** A raw script says *how* to click, not *what* it wants. A contract says what element is meant (target), what must be true afterwards (postconditions), and what retrying would cost (risk). Those three facts are exactly what a safe recovery needs.

**Trade-off.** Contracts take more work to write than `page.click("#save")`. The engine derives implicit postconditions where it can, for example that a fill leaves the field's value equal to what was typed. Declared postconditions remain the strongest evidence.

## 4. The state machine

Each action runs through an explicit transition table (`packages/core/src/machine.ts`, ADR 0002). There are 14 states:

```
PENDING → RESOLVING → VALIDATING → EXECUTING → VERIFYING → SUCCEEDED
                │           │           │           │
                └───────────┴───────────┴───────────┴──→ CLASSIFYING_FAILURE
CLASSIFYING_FAILURE → RESOLVING (settle and re-resolve once)
                    → DISCOVERING_CANDIDATES → RANKING_CANDIDATES → POLICY_CHECK → RECOVERING → VERIFYING_RECOVERY
                    → POLICY_CHECK / ABSTAINED / FAILED
```

Every transition is checked against the table, so an illegal transition throws. Every transition is recorded with a timestamp and a reason, and the dashboard shows them.

**Why not XState or implicit control flow.** A table of 14 rows can be reviewed in one sitting, and tests can assert that every path ends in a terminal state. A library would add a dependency and hide the table behind configuration.

**Termination.** Recovery is bounded: at most `maxRecoveries` per action (hard cap 3) and 5 per run. One settle-and-re-resolve is allowed per action. Each loop iteration either consumes a budget or ends. So every action terminates.

Rejected experiments added one transition, RANKING_CANDIDATES → RESOLVING (re-observe), on the experimental branch only.

## 5. Failure classification

`classify.ts` maps Playwright errors to classes: SELECTOR_MISSING, SELECTOR_AMBIGUOUS, IDENTITY_MISMATCH, DELAYED_RENDER, DETACHED, NOT_ACTIONABLE, NAVIGATION_TIMEOUT, NETWORK_FAILURE, PRECONDITION_FAILED, UNVERIFIED_COMPLETION and UNKNOWN.

The most important output is **dispatch**: did the input event possibly reach the page?

- Playwright's call log prints "performing click action" only after its actionability checks pass. A timeout *without* that line means the click never happened: **not-dispatched**.
- With that line, the click may have happened: **maybe-dispatched**.
- After a successful click whose postconditions fail: **dispatched**.

Dispatch decides whether retrying is safe (section 9).

## 6. Resolution, identity check and settling (adopted)

1. **Resolve.** Wait up to `resolveTimeoutMs` (1000 ms) for the preferred locator to be attached. 0 matches gives SELECTOR_MISSING, and more than 1 gives SELECTOR_AMBIGUOUS.
2. **Identity check.** If a locator *does* match, the engine fingerprints the element and scores it against the target (section 7). If the score is below 0.45, the class is IDENTITY_MISMATCH. This catches a stale ID that now points at a different element. With no comparable features, there is no evidence either way, so the check is skipped rather than failed.
3. **Settle once.** On SELECTOR_MISSING, wait for the DOM to be quiet for 250 ms (MutationObserver, cap 1500 ms), then re-resolve. This handles late rendering without fixed sleeps.

**Measured cost** (dev profile): on an action that needs recovery, the 1000 ms resolve wait is 69% of the time. Section 14 explains why the attempts to shorten it were rejected.

## 7. Recovery: fingerprints, constraints and scoring (adopted)

### 7.1 Snapshot

`fingerprint.ts` runs one script in the page. For each visible, interactive element it records: tag, role (explicit or implicit), accessible name, visible text, label, container (nearest landmark, dialog, form or section, with its name and role), whether it is inside an open modal, `data-testid`, `id`, `name`, `type`, DOM depth, nearby text and the ancestor path. Snapshots are bounded (maximum nodes and depth; frames and shadow roots are counted and reported).

### 7.2 Hard constraints (filters before scoring)

A candidate is **never** chosen, whatever its score, if:

- it is not visible, or it is disabled for an action that needs it enabled;
- its role does not fit the action (a click needs button, link, checkbox, radio, switch, tab, menuitem or option; a fill needs a text-like role; a select needs a native `<select>`);
- a modal dialog is open and the candidate is outside it (ARIA makes the rest of the page inert);
- the target names its container, that container still exists, and the candidate is outside it (ADR 0004).

**Why filters and not weights.** A weight can always be outvoted by enough similarity elsewhere. A filter cannot. The decoy failures found during development came from exactly that kind of outvoting.

### 7.3 Similarity primitives (`similarity.ts`)

All return values in [0, 1]. They are heuristics, not probabilities.

- **normalizeText**: NFKD, strip accents, lowercase, punctuation to spaces, collapse spaces.
- **Jaccard** on token sets: |A ∩ B| / |A ∪ B|.
- **Soft Jaccard**: like Jaccard, but two tokens also match if the shorter one (at least 4 characters) is a prefix of the longer one ("deploy" ~ "deployment"). Matching is greedy and one-to-one, so the value stays in [0, 1].
- **Levenshtein distance**: the minimum number of single-character insertions, deletions and substitutions. Computed by dynamic programming in O(n·m) time with two rows (O(min(n, m)) memory), inputs capped at 128 characters.
- **editSimilarity** = 1 − lev(a, b) / max(|a|, |b|).
- **textSimilarity** = 1 if the normalized strings are equal, otherwise 0.5 · softJaccard + 0.5 · editSimilarity. Token overlap handles reordered words; edit similarity handles small spelling changes.

### 7.4 Feature scores

| Feature | Weight | Similarity |
|---|---|---|
| name | 0.35 | max(textSim(target name, name), 0.9 · textSim(target name, visible text)) |
| role | 0.20 | 1 if equal; 0.5 if same family (button/link/tab/menuitem, checkbox/switch/radio, ...); else 0 |
| label | 0.10 | textSim of labels |
| container | 0.20 | 0.75 · textSim(names) + 0.25 · [roles equal] |
| stable | 0.10 | weighted match of testId (weight 2), name attribute, type, id |
| structure | 0.05 | 0.5 · [tag equal] + 0.5 · (1 − min(|depth difference|, 5) / 5) |

Only features the target actually specifies are scored. Weights are **renormalized** over them: if the target has only name and role, those two weights become 0.35 / 0.55 and 0.20 / 0.55. The total score is

  score = Σ_f sim_f · w_f / Σ_f w_f,

so it stays in [0, 1] whatever the target contains, and each feature's contribution is shown in the dashboard.

**Why these weights.** Name carries the most identity. Role and container say *where* and *what kind*. Stable attributes are often missing or regenerated. The weights were set by reasoning on the dev split and never tuned on held-out data. The calibration sweep (section 12) later checked the thresholds.

### 7.5 Decision rule

Let s₁ and s₂ be the best and second-best scores, and margin m = s₁ − s₂. The engine **acts only if all hold**:

1. s₁ ≥ minScore, where minScore = 0.55, or 0.65 for side-effecting actions (`sideEffectScoreBonus` 0.10);
2. the best candidate has **identity evidence**: name similarity ≥ 0.3, or label similarity ≥ 0.5, or stable-attribute similarity ≥ 0.5 (skipped only if the target has none of these features);
3. m ≥ minMargin = 0.10.

Otherwise it **abstains**, with a reason: no-candidates, low-confidence, no-identity-evidence or ambiguous. Ties are broken by document order only for display; a tie can never pass the margin rule.

**Why abstain.** Similo and similar tools always return the top candidate. In the swap experiments, that made Similo click the wrong button in 3 of 3 trials and report success twice. Abstaining turns a possible wrong action into a visible failure that a human or an outer agent can handle.

**Why the identity rule.** Role and container match many elements on a page. Without the rule, a candidate in the right place with the wrong name could pass on context alone. In the calibration sweep, the identity rule caused all 20 refusals; no threshold setting ever produced a wrong action.

**Complexity.** O(n · L²) for n candidates with names capped at L characters (edit distance dominates), plus O(n log n) for sorting. Measured ranking time: under 1 ms for typical pages.

### 7.6 Learned fingerprints

After an action succeeds *and is verified*, the engine can store the element's fingerprint (`MemoryFingerprintStore`). Later runs use it as a richer target. Only verified actions are learned from, so a wrong click can never become the reference.

## 8. Verification (adopted)

After executing, the engine checks implicit and declared postconditions, polling for up to 3000 ms. Success requires both. If they fail, the class is UNVERIFIED_COMPLETION with dispatch "dispatched".

**Why a separate verify budget.** In an early version the verify wait could use up the whole action budget, which turned slow confirmations into timeouts. This was a validity bug, fixed and documented.

## 9. Side-effect policy (adopted, `packages/policy`)

The policy runs *before* any time check, so an uncertain write is always reported as ABSTAINED/indeterminate, never hidden as a timeout.

| Situation | Decision |
|---|---|
| Not dispatched, element problem | recover another element |
| Not dispatched, other problem | re-execute (safe: nothing happened) |
| Maybe or certainly dispatched, `read-only` or `idempotent` | re-execute (repeating is harmless) |
| Maybe or certainly dispatched, `side-effecting` | **ABSTAINED, indeterminate**: do not retry |
| Budget exhausted | FAILED (indeterminate if a side effect may have happened) |

**Invariant.** A side-effecting action that may have reached the application is never repeated, because postconditions cannot prove a negative. TracePilot therefore does not claim exactly-once execution. That needs an idempotency key or a server-side lookup, which only the application can provide.

**Measured value** (ablation): removing the policy produced 6 duplicate side effects; removing the margin, 8 incorrect actions; removing postconditions, 12 silent failures.

### Verified-absence retry (exploratory)

`packages/core/src/verified-retry.ts` (experimental branch) relaxes the invariant in one narrow case: retry a write only when a fresh, authoritative re-read *positively shows the old state* (the change is absent). On BreakingWeb's write faults, where every fault leaves the write uncommitted, it completed 30/30 with no duplicates, against 0/30 for the frozen engine. It needs a per-task read model, and it was never confirmed on fresh tasks, so it is not in the release.

## 10. Browser providers and Steel

`packages/steel` provides the same interface for local Chrome and Steel cloud sessions: `sessions.create`, then `connectOverCDP(websocketUrl)`, the first context, and on release `browser.close()` followed by `sessions.release`. The engine does not know which provider runs it. See `docs/STEEL.md` for commands that keep keys out of the shell history and the repository.

## 11. Measurement

### 11.1 Ground truth and metrics

The fixture server records every write, decoy click, page view and dropped write per run ID. Validators turn that record into three booleans: **correct** (the intended effect happened), **incorrect** (an unintended action reached the app) and **duplicate** (the intended effect happened more than once).

- **Verified completion**: correct, whatever the runtime reported.
- **Confirmed completion**: the runtime reported success *and* correct.
- **Silent failure**: the runtime reported success but ground truth disagrees.
- **Abstention**: the runtime stopped on purpose.

The difference between verified and confirmed matters. On ghost-submit, the write sometimes lands even though the confirmation is lost. TracePilot abstains, so the trial is verified but not confirmed. That is the honest answer: it could not know.

### 11.2 Wilson score interval

For k successes in n trials, with p̂ = k/n and z = 1.96 for 95%:

  center = (p̂ + z²/2n) / (1 + z²/n)
  half-width = z · √(p̂(1 − p̂)/n + z²/4n²) / (1 + z²/n)

The interval is [center − half-width, center + half-width]. Unlike the normal approximation p̂ ± z√(p̂(1 − p̂)/n), it stays inside [0, 1] and does not collapse to zero width at 0/n or n/n. That matters here, because many cells are 0/6 or 6/6. For example, 6/6 gives [61%, 100%], not "100% ± 0".

### 11.3 Percentiles

P50 and P95 use the nearest-rank method: sort the values and take the ⌈p·n⌉-th. No interpolation, so every reported latency was actually observed.

### 11.4 Pre-registration

Every confirmatory experiment was written down before it ran (`docs/external/PREREGISTRATION.md`, amendments 1 to 11): tasks, conditions, seeds, strategies, metrics, predictions and the adoption rule. Changes after a run are dated amendments, and discarded runs are kept and explained. The aim is to make it impossible to choose the rule after seeing the data.

### 11.5 Splits and seeds

- **Dev split** (TraceBench search, settings, deploy): used for design and tuning.
- **Holdout split** (search-auth, deploy-prod, records-filter, notify-toggle, nav-deploy): never used to change anything.
- **Fresh seeds** for each confirmatory run (404 to 606, 1212 to 1616, 2020 to 2222), so no confirmatory trial repeats a trial that was seen during design.
- **External tasks**: each BreakingWeb test used tasks never run before.

## 12. Threshold calibration (adopted defaults)

Each faulted trial ran once with permissive thresholds, recording each recovery decision (top score, margin, risk, identity outcome). Every grid point (minScore 0.35 to 0.75; minMargin 0 to 0.20) is then replayed **exactly**. If every recovery in a trial would still act, execution is identical to the recorded run, so its outcome holds. Otherwise the first refusing recovery abstains, and nothing after it runs.

Result: the default (0.55, 0.10) is the most permissive point of a plateau. Dev: 45/55. Holdout: 65/75, Wilson interval [77%, 93%]. Stricter settings only lost completions, and no grid point produced a wrong action or a silent failure. The sweep did **not** include duplicate buttons, where the ablation shows the margin prevents 8 wrong actions. So the flat margin curve does not mean the margin is useless.

## 13. TraceBench

A local fault-injection site with 8 tasks (search, settings dialog, two-step deploy, record filter, notification toggle, navigation) and 10 fault types: ID mutation, text change, DOM reorder, delayed render, component replacement, similar decoy, duplicate buttons, ghost submit, network interruption and navigation divergence. Faults are seeded, so a (task, condition, seed) triple is reproducible. Strategies run in a seeded random order behind a lock, so no strategy always runs while the machine is busier.

## 14. Experiments and decisions

| Feature | Status | Evidence |
|---|---|---|
| Core runtime (sections 4 to 9) | adopted | TraceBench standard: confirmed completion D 59/90 against B 36/90 and A 18/90, with 0 incorrect, duplicate or silent results |
| Select-by-label verification fix | adopted | a bug in a string-`evaluate` call, fixed with a regression test; backported to `main` |
| Default thresholds | adopted | calibration sweep |
| Verified-absence retry | exploratory | P0-A: 30/30, no duplicates |
| C1: score nearby text and ancestor path for learned targets | rejected | safe (0 wrong, including adversarial swaps) and better on decoys (9/9 against 3/9), but failed the pre-registered non-inferiority rule on delayed render (11/15 against 12/15) |
| C2: scale the run budget with workflow length | rejected | loosens a global safety limit |
| C3: skip the second quiet wait | rejected | lost 5 delayed-render trials |
| A1: stop waiting for a missing locator when the DOM is quiet | rejected (ablation) | about 50% lower P50 but lost every held-out delayed-render trial |
| A1F: A1 plus a fallback bounded by the original wait budget | rejected | E1: same completion, P50 3013 → 1516 ms; E2: delayed render 3/6 against 6/6 |
| A1A2: A1 plus re-observe after a DOM change | rejected | the same failure as A1F |
| Progressive ranking, fingerprint cache, visual stage | not built | profiling: ranking < 1 ms and snapshot about 8 ms, so no measurable gain was possible; position evidence is what misled Similo |
| LLM-agent comparison | pending | pre-registered; waiting for an API key; $0 spent |

### Why A1F failed

In the delayed cancel-order task, A1 gives up before the MSFT "Cancel" button exists. Recovery then sees the AAPL and GOOGL "Cancel" buttons, which score almost the same (margin 0.008), and abstains as *ambiguous*. The fallback is triggered only by *insufficient* evidence, so it never fires. The abstention was safe, but completion dropped. The lesson: failing over early exposes look-alike siblings of an element that has not rendered yet. The dev tasks had no look-alike siblings, which is why dev data could not reveal this. It is a clear example of why held-out tests with new task structures matter.

## 15. Comparison with established tools

- **Similo** (Nass et al., TOSEM 2023): 14 weighted attributes, including XPath and screen position; always picks the top candidate. Port: `benchmarks/external/similo.ts` (clean room, because the reference repository has no license). Similo was better on redesign and ambiguous labels, where position was still correct. It made 12 wrong actions across K1 and E2, all where position or name evidence pointed at the wrong element.
- **VON Similo** (ICST 2023) merges visually overlapping DOM nodes. A replication (Kluge and Stocco, 2025) found more false positives. It was not ported.
- **Learning to rank** (Coppola et al., JSS 2025): no clear gain over fixed weights, and it needs labelled data. Not used.
- **Healenium** and **Stagehand**: discussed in `docs/external/RESULTS.md`; not run head-to-head.

## 16. Bugs found by the validation itself

Each was found because a result looked wrong, then fixed with a test that fails on the old code, and disclosed:

1. A fixture network fault made Chrome retry the POST (duplicate) → the fixture now sends a truncated response.
2. Missing page-view ground truth produced 15 false "silent failures" → recorded and tested.
3. The verify wait could consume the action budget → separate verify budget.
4. Playwright's `locator.evaluate` with a string does not call the function → function arguments; one run discarded.
5. `page.evaluate` with a function compiled by tsx contains an `__name` helper that does not exist in the page → the in-page wait is a string expression.
6. The calibration replay used the decision label `act` where the engine says `accept`, and the condition filter dropped composite faults → both fixed; the first dev collection was discarded.
7. The BreakingWeb backend grew to 5.9 GB of memory → it is restarted before each run.

## 17. Limitations

- Fixture and BreakingWeb pages are simpler than production sites. The BreakingWeb DOM-fault sets are a modified benchmark.
- Cells hold 3 to 15 trials, so only large differences are meaningful (see the Wilson intervals).
- Frames and closed shadow roots are skipped, but counted and reported.
- Exactly-once execution is not provided (section 9).
- The 1000 ms resolve wait makes recovery slow, and no tested shortcut kept delayed-render reliability.

## 18. Questions you should be ready to answer

**Why not just use an LLM to pick the element?** An LLM is a stronger ranker but not a safer one: it can still pick a look-alike, it is slower and it costs money. TracePilot's value is the decision rule (constraints, identity evidence, margin) and the side-effect policy. An LLM ranker could sit inside the same rule. The comparison is pre-registered but has not run yet.

**Isn't abstaining just failing?** It fails *visibly*. A wrong action or a silent failure is far more costly in an agent that moves money, sends messages or changes settings. The metrics separate the two, and TracePilot had 0 wrong actions across every published experiment.

**Why are scores not probabilities?** Nothing calibrates them against outcomes. A score of 0.8 does not mean an 80% chance of being right. The thresholds are decision boundaries checked by the sweep, not confidence levels.

**Why did you reject changes that improved some numbers?** Each adoption rule was fixed before the run. C1 improved decoys but lost one delayed-render trial on fresh data. Changing the rule afterwards would make every reported result unreliable.

**What would you do next?** (1) Run the LLM comparison. (2) Test a fallback that also triggers on ambiguity while the preferred locator is still missing, under a new pre-registration. (3) Add idempotency keys to the fixture, to test exactly-once writes.
