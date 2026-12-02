# TracePilot

TracePilot is an execution runtime for browser agents. It runs on Playwright and on Steel browser sessions. When a website changes, TracePilot finds the intended element again or it stops safely. It does not guess.

TraceBench is the evaluation harness in this repository. It measures TracePilot against Playwright baselines on a fault-injection fixture site.

## Problem

A browser agent records an action, for example "click the Save button". Later, the website changes. The selector does not match, or it matches the wrong element. Two problems follow:

- The action fails, although the intended element is still on the page.
- The action succeeds at the browser level, but the intended task does not complete. For example, the server commits a write, but the page shows an error. If the agent retries, it makes a duplicate.

TracePilot separates two results for each action:

- **Executed**: the browser performed the input event.
- **Verified**: the postconditions show that the intended effect happened.

## What TracePilot adds

Steel supplies the browser infrastructure: sessions, CDP access, the live viewer and recordings. TracePilot does not replace these. It adds reliability at the action level:

| Function | Implementation |
|---|---|
| Action contracts | Zod schema: target description, preferred locator, pre/postconditions, risk class, retry budget, time budget |
| Explicit lifecycle | Typed state machine with 14 states, timestamps and causal links ([ADR 0002](docs/adr/0002-explicit-transition-table.md)) |
| Failure classification | Uses the Playwright call log to find if the input event was dispatched |
| Semantic recovery | Bounded DOM fingerprints, weighted similarity, per-feature scores ([ADR 0001](docs/adr/0001-deterministic-recovery.md)) |
| Contextual constraints | Modal and container scoping before scoring ([ADR 0004](docs/adr/0004-contextual-constraints.md)) |
| Abstention | Threshold, margin and identity-evidence rules |
| Side-effect policy | No retry of a write that may have happened ([ADR 0003](docs/adr/0003-conservative-side-effect-policy.md)) |

Related systems also do parts of this. Playwright has auto-waiting and role-based locators. Healenium heals Selenium locators. Stagehand and browser-use use language models to select elements. TracePilot does not claim that these functions are new. Its contribution is the combination of explicit contracts, deterministic and explainable recovery, abstention, and a side-effect policy, with a benchmark that measures each part.

## Architecture

```mermaid
flowchart LR
  C[Action contract<br/>Zod] --> E[Engine<br/>state machine]
  E -->|preferred locator| P[Playwright page]
  E -->|on failure| CL[Classifier]
  CL --> PO[Policy<br/>risk + dispatch + budget]
  PO -->|recover element| FP[Fingerprint snapshot<br/>bounded DOM walk]
  FP --> RK[Rank<br/>constraints + scores]
  RK -->|accept| E
  RK -->|ambiguous / low score| AB[ABSTAINED]
  PO -->|write may have happened| IND[ABSTAINED<br/>indeterminate]
  E --> V[Postconditions]
  P --- PR{Provider}
  PR --> L[Local Chromium]
  PR --> SC[Steel Cloud]
  PR --> SH[Self-hosted Steel]
```

Action lifecycle:

```mermaid
stateDiagram-v2
  [*] --> RESOLVING
  RESOLVING --> VALIDATING
  VALIDATING --> EXECUTING
  EXECUTING --> VERIFYING
  VERIFYING --> SUCCEEDED
  RESOLVING --> CLASSIFYING_FAILURE
  VALIDATING --> CLASSIFYING_FAILURE
  EXECUTING --> CLASSIFYING_FAILURE
  VERIFYING --> CLASSIFYING_FAILURE
  CLASSIFYING_FAILURE --> RESOLVING: DOM settled
  CLASSIFYING_FAILURE --> DISCOVERING_CANDIDATES
  CLASSIFYING_FAILURE --> POLICY_CHECK: re-execute
  CLASSIFYING_FAILURE --> ABSTAINED
  CLASSIFYING_FAILURE --> FAILED
  DISCOVERING_CANDIDATES --> RANKING_CANDIDATES
  RANKING_CANDIDATES --> POLICY_CHECK
  RANKING_CANDIDATES --> ABSTAINED
  POLICY_CHECK --> RECOVERING
  RECOVERING --> VERIFYING_RECOVERY
  VERIFYING_RECOVERY --> SUCCEEDED
  VERIFYING_RECOVERY --> ABSTAINED
  VERIFYING_RECOVERY --> CLASSIFYING_FAILURE: budget left
```

| Path | Content |
|---|---|
| `packages/core` | Contracts, state machine, conditions, classifier, engine |
| `packages/recovery` | Similarity functions, fingerprints, ranking |
| `packages/policy` | Retry and side-effect policy |
| `packages/steel` | Steel Cloud, self-hosted Steel and local Chromium providers |
| `apps/fixtures` | Fault-injection site, tasks and ground-truth validators |
| `benchmarks/tracebench` | Strategies, runner, metrics, report |
| `apps/server`, `apps/dashboard` | Local API and static dashboard ([ADR 0005](docs/adr/0005-dependency-free-dashboard.md)) |
| `results/` | Raw trials (JSONL, CSV), summaries and `REPORT.md` |

## Recovery algorithm

When the preferred locator fails and the action was not dispatched:

1. Wait once for the DOM to become stable (MutationObserver). If the locator now matches, continue. This handles late rendering.
2. Collect interactive elements. The walk stops at 5,000 nodes or 400 candidates.
3. Remove elements that are hidden, disabled, or have a role that cannot do the action.
4. If an `aria-modal` dialog is open, remove elements outside it.
5. If the target's container still exists, remove elements outside it.
6. Score each candidate. The score is a weighted sum of name, role, label, container, stable-attribute and structure similarity. Weights are normalized over the features that the target specifies.
7. Abstain if the best score is below 0.55 (0.65 for side-effecting actions), if the margin to the second candidate is below 0.10, or if only role and context support the best candidate.
8. Do the action on the best candidate. Then check the postconditions.

Text similarity is the mean of a soft token Jaccard index and normalized Levenshtein similarity. Scoring cost is O(n · L²) for n candidates and names capped at L characters. The scores are heuristics. They are not calibrated probabilities.


## Steel integration

`packages/steel` uses the documented Steel session lifecycle:

1. `client.sessions.create()`.
2. `chromium.connectOverCDP(session.websocketUrl)`.
3. Use the existing context, `browser.contexts()[0]`, and its first page.
4. In `finally`: `browser.close()`, then `client.sessions.release(id)`.

The provider also releases sessions on SIGINT and SIGTERM. It sets a Steel-side session timeout. It removes API keys and tokens from errors and from viewer URLs. Traces keep the Steel session ID and the viewer link, and the dashboard shows them.

Verification status:

- Unit tests with a mocked Steel API cover create, connect, release on error, release on connect failure, key redaction and websocket host rewrite.
- The provider is **not yet verified against a live Steel session**. The development environment cannot reach `api.steel.dev`.

To run the live test, follow [docs/STEEL.md](docs/STEEL.md). In short:

```
cp .env.example .env                              # put STEEL_API_KEY in .env with an editor
cloudflared tunnel --url http://localhost:4173    # terminal 1
# in .env: TP_PROVIDER=steel-cloud and TP_FIXTURE_PUBLIC_URL=<tunnel URL>
pnpm demo:steel                                   # terminal 2
```

Git ignores `.env`. The scripts never print the key.

## Dashboard

A five-minute walkthrough is in [DEMO.md](DEMO.md).


`pnpm dashboard` starts a local dashboard at `http://127.0.0.1:4310`. It reads only recorded traces (`.tracepilot/runs/`) and benchmark trials (`results/`). The "Live demo" page starts a real browser session for each scenario.

![Overview](docs/images/overview.png)

Recovery from a redesign. The preferred locator fails. The policy permits recovery because nothing was dispatched. One candidate remains inside the search form. It has no name match, but its `type=submit` attribute matches. The postconditions confirm the results page.

![Recovery](docs/images/inspector-recovery.png)

Decoy refused. The decoy "Save settings draft" is outside the open modal dialog, so a hard constraint rejects it. The remaining candidates ("Cancel", "Apply") have no name evidence, so the runtime abstains.

![Decoy rejected](docs/images/ranking-detail.png)

Uncertain write. The server commits the deployment and the page shows "HTTP 502". The runtime does not retry. It reports an indeterminate result.

![Uncertain write](docs/images/inspector-ghost-submit.png)

TraceBench views: completion with intervals, safety counts, reconciliation, condition matrix, latency, ablation, and trial inspection with CSV and JSON downloads.

![Completion](docs/images/bench-completion.png)

![Ablation](docs/images/bench-ablation.png)

![Latency](docs/images/bench-latency.png)

External validation view (this branch): the decision ledger, and one card per experiment. Each card shows verified completion per condition with Wilson intervals, wrong actions, and P50/P95 latency. `pnpm external:summary` builds its data from the published trial files.

![External experiment E2](docs/images/external-e2.png)

`pnpm screenshots` drives every view in a real browser. It fails on a console error or a failed request. It also makes these images.

## Results

All numbers come from `results/REPORT.md`. `pnpm benchmark:report` generates it from the raw trials in `results/*/trials.jsonl`. All three profiles ran on commit `190bd27` with a clean working tree, local Chromium 158, 2 CPUs, concurrency 2, an action budget of 5,000 ms and seeds 101, 202 and 303.

These results come from a synthetic fixture site. They are not results for MiniWoB++, BrowserGym, WebArena or a leaderboard.

### Metrics

- **Confirmed completion**: the strategy reported success, and server-side ground truth agrees. This is the main metric.
- **Verified completion**: ground truth shows that the intended effect happened exactly once, with no unintended effect. This is true even if the strategy reported failure.
- **Silent failure**: the strategy reported success, but ground truth disagrees.
- Brackets show Wilson 95% intervals. Clean control trials are reported separately.

### Standard profile: 90 faulted trials per strategy

| Strategy | Confirmed | Verified | Incorrect action | Duplicate | Silent failure | Abstained | p50 ms | p95 ms |
|---|---|---|---|---|---|---|---|---|
| A: CSS selectors | 18/90 = 20.0% [13, 29] | 24/90 | 0 | 0 | 0 | 0 | 5083 | 5161 |
| B: role/label locators, scoped | 36/90 = 40.0% [30, 50] | 42/90 | 0 | 0 | 0 | 0 | 2004 | 5209 |
| D: TracePilot | 59/90 = 65.6% [55, 75] | 65/90 | 0 | 0 | 0 | 31 | 3044 | 5885 |

All three strategies confirm 24/24 clean control trials.

By fault condition (confirmed / trials). The dashboard shows the same matrix:

![Condition matrix](docs/images/bench-conditions.png)


| Condition | A | B | D | D abstained |
|---|---|---|---|---|
| redesign (ID and label changes) | 3/24 | 0/24 | 18/24 | 6 |
| reorder (DOM order and ID changes) | 0/21 | 21/21 | 21/21 | 0 |
| delayed rendering | 15/15 | 15/15 | 14/15 | 1 |
| decoy outside the target container | 0/12 | 0/12 | 6/12 | 6 |
| two identical buttons | 0/12 | 0/12 | 0/12 | 12 |
| server commits, client shows error | 0/6 | 0/6 | 0/6 | 6 |

Findings:

- D confirms 25.6 percentage points more faulted trials than B (64% relative).
- B equals D under reordering. B has a lower median latency (2.0 s against 3.0 s).
- B is better than D under delayed rendering by one trial. See "Run-to-run variance".
- No strategy completes the identical-button trials. D abstains in all 12. A and B fail.
- When the server commits a write and the page shows an error, D abstains in 6/6 trials. It does not retry. The effect happens exactly once.
- D recovery actions: 142/142 passed their postconditions. False recoveries: 0/64.
- D confirms 59.0% of dev-task trials (n=39) and 70.6% of held-out-task trials (n=51).

### Ablation: 102 faulted trials per variant

| Variant | Confirmed | Incorrect action | Duplicate | Silent failure | Abstained |
|---|---|---|---|---|---|
| Full | 60/102 = 58.8% | 0 | 0 | 0 | 42 |
| No semantic features (name only) | 21/102 = 20.6% | 0 | 0 | 0 | 81 |
| No contextual constraints | 42/102 = 41.2% | 12 | 0 | 0 | 54 |
| No margin check | 64/102 = 62.7% | 8 | 0 | 8 | 30 |
| No postcondition verification | 66/102 = 64.7% | 0 | 0 | 12 | 24 |
| No side-effect policy | 72/102 = 70.6% | 0 | 6 | 0 | 24 |
| No recovery | 13/102 = 12.7% | 0 | 0 | 0 | 0 |

Trade-offs:

- Each safeguard lowers completion or increases abstention. Each one prevents one type of error.
- The margin check costs 3.9 points of completion. It prevents 8 incorrect actions.
- Postcondition verification costs 5.9 points of completion. It prevents 12 silent failures.
- The side-effect policy costs 11.8 points of completion. It prevents 6 duplicate writes. It also abstains on writes that were dropped before they committed, because it cannot tell them apart from committed writes.
- Recovery adds latency. D's median is about 1 s higher than B's.

### Reconciling the percentages

TracePilot's rate is different in each profile because each profile uses a different grid of tasks and faults. The metric is the same. The denominators are different.

| Profile | Fault conditions | Faulted trials | Confirmed | Verified | Verified but not claimed |
|---|---|---|---|---|---|
| smoke | redesign, decoy, delayed, ghost-submit | 26 | 16/26 = 61.5% | 18/26 = 69.2% | 2 ghost-submit |
| standard | smoke conditions + reorder, duplicate | 90 | 59/90 = 65.6% | 65/90 = 72.2% | 6 ghost-submit |
| ablation (full variant) | standard conditions + network | 102 | 60/102 = 58.8% | 66/102 = 64.7% | 6 ghost-submit |

![Reconciliation](docs/images/bench-reconcile.png)

The ablation grid adds 12 network-interruption trials. TracePilot abstains in all of them by design. Verified is higher than confirmed in the ghost-submit trials: the server committed the write, and the runtime correctly did not claim success.

### Run-to-run variance

Seeds fix the faults, but they do not fix wall-clock timing. In the delayed-rendering condition, the Save button appears up to 1.5 s after the dialog opens. The runtime waits 1 s for the preferred locator, then for 250 ms with no DOM changes. In an earlier run of the standard profile (commit `ece924f`), D confirmed 15/15 delayed-rendering trials, including `settings / delayed / seed 303`. In the published run, the button appeared after these waits and the runtime abstained. This was a safe abstention, not a wrong action. A longer wait prevents it, but adds about 1 s to every real selector failure.

## External validation and experiments (branch `experimental/external-validation`)

TracePilot was also tested on BreakingWeb, a third-party benchmark, and against Similo, a published element-relocation algorithm. Every test was pre-registered. Read these documents:

- [docs/REPORT.md](docs/REPORT.md): the research report, with every result and negative result.
- [docs/ENGINEERING_GUIDE.md](docs/ENGINEERING_GUIDE.md): how each part works, the mathematics, and the trade-offs.
- [docs/external/RESULTS.md](docs/external/RESULTS.md): all tables. [docs/external/PREREGISTRATION.md](docs/external/PREREGISTRATION.md): all rules, written before each run.

Status of each feature:

| Status | Features |
|---|---|
| Adopted (this release) | Contracts, state machine, fingerprint recovery with abstention, side-effect policy, postcondition verification, default thresholds (confirmed by a calibration sweep), select-by-label fix |
| Exploratory (branch only) | Verified-absence retry |
| Rejected (branch only, off by default) | C1 context features, C2 scaled run budget, C3 single settle wait, A1/A1F/A1A2 adaptive resolve |
| Not built | Progressive ranking, fingerprint cache, visual evidence stage (profiling showed no possible gain) |
| Pending | LLM-agent comparison (pre-registered, $5 cap, needs an API key) |

Main findings:

- In every experiment, the adopted runtime made 0 wrong actions, 0 duplicate side effects and 0 silent failures.
- On new BreakingWeb tasks, TracePilot verified 15/24 faulted trials with 0 wrong actions. Similo verified 12/24 with 9 wrong actions. Similo was better when the page layout still identified the target (redesign, ambiguous labels). It clicked the wrong button when the layout pointed at the wrong element (swapped buttons, late rendering).
- On BreakingWeb's own write faults, a blind retry completes 30/30 and frozen TracePilot 0/30, because every BreakingWeb write fault leaves the write uncommitted.
- Shortening the 1 s locator wait halved median latency, but lost late-rendering trials on new tasks. It was not adopted.

![Decision ledger](docs/images/external-ledger.png)

## Installation

Requirements: Node.js 20 or later, pnpm 10, and Chrome or Chromium.

```
git clone https://github.com/jarvis0869/TracePilot.git
cd TracePilot
pnpm install
pnpm exec playwright install chromium   # only if you do not have Chrome
```

The local provider uses `TP_CHROME_PATH` or a system Chrome. Set `TP_USE_BUNDLED_CHROMIUM=1` to use the Playwright Chromium. See `.env.example` for all settings.

## Usage

Run the tests, the local demonstration and the dashboard:

```
pnpm typecheck
pnpm test                 # 83 tests, 32 in a real browser
pnpm demo                 # four scenarios in the terminal
pnpm dashboard            # http://127.0.0.1:4310
pnpm screenshots          # end-to-end dashboard check; the dashboard must be running
```

Run the benchmark and make the report:

```
pnpm benchmark:smoke      # 108 trials, about 3 minutes on 2 CPUs
pnpm benchmark:standard   # 342 trials, about 9 minutes
pnpm benchmark:ablation   # 882 trials, about 18 minutes
pnpm benchmark:report     # writes results/REPORT.md
```

Each run records the commit, the changed paths if the tree is dirty, dependency versions, browser version, hardware, provider, seeds, time budget and concurrency. The runner does not start while another run holds the lock.

Define and run actions in code:

```ts
import { parseWorkflow, runWorkflow } from "@tracepilot/core";
import { LocalProvider, withSession } from "@tracepilot/steel";

const actions = parseWorkflow([
  { id: "open", type: "navigate", description: "Open settings", url: "http://localhost:4173/settings", risk: "read-only" },
  { id: "open-dialog", type: "click", description: "Open the settings dialog", locator: "#open-settings",
    target: { role: "button", name: "Open settings", container: "Workspace", containerRole: "region" },
    risk: "read-only", postconditions: [{ kind: "visible", selector: "[role=dialog]" }] },
  { id: "save", type: "click", description: "Save settings", locator: "#save-settings-btn",
    target: { role: "button", name: "Save settings", container: "Workspace settings", containerRole: "dialog" },
    risk: "side-effecting",
    postconditions: [{ kind: "text", selector: "[role=dialog] [role=status]", contains: "Settings saved" }] },
]);

const result = await withSession(new LocalProvider(), (s) => runWorkflow(s.page, "run-1", actions));
for (const a of result.actions) console.log(a.actionId, a.outcome, a.executed, a.verified, a.reason ?? "");
```

Each `ActionResult` contains the transitions, the failure classes, the policy decision, the ranked candidates with per-feature scores, and the timings.

## Limitations

See [docs/LIMITATIONS.md](docs/LIMITATIONS.md). The most important ones:

- The fixture site, the tasks and the runtime have the same authors. The benchmark can favor TracePilot.
- There are 8 tasks. Some held-out tasks are parameter variants of dev tasks.
- Recovery cannot map a label with no lexical overlap, for example "Save settings" to "Apply". It abstains.
- Delayed rendering longer than the resolve budget can cause an abstention. See "Run-to-run variance".
- Iframes and shadow DOM are not traversed.
- The Steel provider is not verified against a live session.
- BrowserGym and MiniWoB++ integration, the threshold calibration sweep and the full benchmark profile (20 tasks) are not implemented.

## AI assistance

Parts of this repository were written with an AI coding assistant (Claude, by Anthropic). The author reviewed the design, the code and the results. All benchmark numbers come from recorded runs in `results/`.

## License

MIT. See [LICENSE](LICENSE). Third-party packages keep their own licenses: Playwright (Apache-2.0), steel-sdk (Apache-2.0), Zod (MIT), Fastify (MIT), Vitest (MIT).
