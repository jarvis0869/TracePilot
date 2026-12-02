# TracePilot demo (5 minutes)

This script shows the four behaviours that matter: recover, refuse, abstain and do not repeat a write. Every step uses a real browser and the fault-injection site, whose server records ground truth.

## Setup (once)

```
pnpm install
pnpm dashboard          # http://127.0.0.1:4310
```

Chrome or Chromium must be installed. To use a Steel cloud browser instead, see `docs/STEEL.md`.

## 1. Recover from a redesign (about 1 min)

Open **Live demo** and click **Recover from a redesign**.

- The search button has a new ID and a new label. The preferred locator matches nothing.
- The inspector shows the failure class (SELECTOR_MISSING, not dispatched), the policy decision (safe to recover), and the candidate ranking with each feature's contribution.
- The chosen candidate passes the score, identity and margin rules. The postcondition confirms the results page.
- Ground truth: the intended effect happened.

## 2. Refuse a decoy (about 1 min)

Click **Refuse a decoy outside the dialog**.

- A "Save settings draft" decoy sits outside the open modal dialog. A hard constraint rejects it before scoring.
- The candidates left inside the dialog have no name evidence, so the runtime abstains instead of guessing.
- Ground truth: no decoy click reached the server.

## 3. Abstain on identical buttons (30 s)

Click **Abstain on identical buttons**. Two candidates score the same, so the margin is 0 and the runtime abstains. Point out that a "self-healing" tool would pick one of them.

## 4. Do not repeat an uncertain write (about 1 min)

Click **Do not repeat an uncertain write**.

- The server commits the deployment, but the page shows "HTTP 502".
- The action was dispatched and is side-effecting, so the policy refuses to retry. The result is ABSTAINED and marked indeterminate.
- Ground truth: exactly one deployment. A blind retry would have made two.

## 5. Evidence (about 1 min)

- **TraceBench** tab: completion with Wilson intervals, the condition matrix, latency and the ablation. Each safeguard prevents one class of error.
- **External validation** tab (branch `experimental/external-validation`): the decision ledger, and the BreakingWeb tests against Similo. Show E2: TracePilot 15/24 with 0 wrong actions; Similo 12/24 with 9 wrong actions.

## From the command line

```
pnpm demo               # the same scenarios, printed as traces
pnpm benchmark:smoke    # about 100 trials
pnpm benchmark:report   # rebuild results/REPORT.md from the trials
```
