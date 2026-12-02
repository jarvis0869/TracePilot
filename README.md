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

## Results

All numbers come from `results/REPORT.md`. The report is generated from the raw trials in `results/*/trials.jsonl`. Environment: commit `ece924f`, local Chromium 158, 2 CPUs, concurrency 2, action budget 5,000 ms, seeds 101, 202 and 303.

These results come from a synthetic fixture site. They are not results for MiniWoB++, BrowserGym, WebArena or a leaderboard.

Standard profile, 270 faulted trials (90 for each strategy), 72 clean control trials:

| Strategy | Confirmed completion | Incorrect action | Duplicate side effect | Silent failure | Abstained | p50 ms | p95 ms |
|---|---|---|---|---|---|---|---|
| A: CSS selectors | 20.0% [13, 29] | 0/90 | 0/90 | 0/90 | 0/90 | 5074 | 5161 |
| B: role/label locators, scoped | 40.0% [30, 50] | 0/90 | 0/90 | 0/90 | 0/90 | 1988 | 5164 |
| D: TracePilot | 66.7% [56, 76] | 0/90 | 0/90 | 0/90 | 30/90 | 3033 | 5891 |

Brackets show Wilson 95% intervals. Confirmed completion means that the strategy reported success and the server-side ground truth agrees. All three strategies complete 24/24 clean control trials.

Findings:

- TracePilot completes 26.7 percentage points more faulted trials than baseline B.
- B is better under DOM reordering with ID changes than A. B and D both complete 21/21 of these trials. B has a lower median latency than D.
- No strategy completes a trial with two indistinguishable buttons. TracePilot abstains in all 12. A and B fail.
- When the server commits a write but the page shows an error, TracePilot abstains as indeterminate in 6/6 trials. It does not retry.
- TracePilot completes 61.5% of dev-task trials and 70.6% of held-out-task trials.

Ablation, 102 faulted trials for each variant:

| Variant | Confirmed completion | Incorrect action | Duplicate | Silent failure | Abstained |
|---|---|---|---|---|---|
| Full | 58.8% | 0 | 0 | 0 | 42 |
| No semantic features (name only) | 8.8% | 0 | 0 | 0 | 93 |
| No contextual constraints | 40.2% | 12 | 0 | 0 | 55 |
| No margin check | 61.8% | 8 | 0 | 8 | 31 |
| No postcondition verification | 63.7% | 0 | 0 | 12 | 25 |
| No side-effect policy | 70.6% | 0 | 6 | 0 | 24 |
| No recovery | 12.7% | 0 | 0 | 0 | 0 |

Each safeguard costs some completion and prevents one type of error. For example, the side-effect policy lowers completion by 11.8 points. It prevents 6 duplicate writes. It also abstains on writes that were dropped before they committed.

## Steel integration

`packages/steel` uses the documented Steel session lifecycle:

1. `client.sessions.create()`.
2. `chromium.connectOverCDP(session.websocketUrl)`.
3. Use the existing context, `browser.contexts()[0]`, and its first page.
4. In `finally`: `browser.close()`, then `client.sessions.release(id)`.

The provider also releases sessions on SIGINT and SIGTERM. It sets a Steel-side session timeout. It removes API keys and tokens from errors and from viewer URLs.

Verification status:

- Unit tests with a mocked Steel API cover create, connect, release on error, release on connect failure, key redaction and websocket host rewrite.
- The provider is **not yet verified against a live Steel session**. The development environment cannot reach `api.steel.dev`.

Run on Steel Cloud. A cloud browser cannot reach `localhost` on your computer. Expose the fixture server with a tunnel first:

```
cloudflared tunnel --url http://localhost:4173
TP_PROVIDER=steel-cloud STEEL_API_KEY=... TP_FIXTURE_PUBLIC_URL=https://<tunnel-host> pnpm demo:steel
```

Run on self-hosted Steel Browser (API on port 3000, no API key):

```
TP_PROVIDER=steel-self-hosted STEEL_BASE_URL=http://localhost:3000 \
TP_FIXTURE_PUBLIC_URL=http://host.docker.internal:4173 pnpm demo:steel
```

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

Run the tests and the local demonstration:

```
pnpm typecheck
pnpm test
pnpm demo
```

Run the benchmark and make the report:

```
pnpm benchmark:smoke      # 108 trials, about 3 minutes on 2 CPUs
pnpm benchmark:standard   # 342 trials, about 9 minutes
pnpm benchmark:ablation   # 882 trials, about 18 minutes
pnpm benchmark:report     # writes results/REPORT.md
```

Each run records the commit, the dirty state, dependency versions, browser version, hardware, provider, seeds, time budget and concurrency. The runner does not start while another run holds the lock.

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
- Iframes and shadow DOM are not traversed.
- The Steel provider is not verified against a live session.
- The dashboard, the API server, BrowserGym and MiniWoB++ integration, and the calibration sweep are not implemented yet.

## AI assistance

Parts of this repository were written with an AI coding assistant (Claude, by Anthropic). The author reviewed the design, the code and the results. All benchmark numbers come from recorded runs in `results/`.

## License

MIT. See [LICENSE](LICENSE). Third-party packages keep their own licenses: Playwright (Apache-2.0), steel-sdk (Apache-2.0), Zod (MIT), Fastify (MIT), Vitest (MIT).
