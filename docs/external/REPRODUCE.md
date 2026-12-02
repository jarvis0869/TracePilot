# Reproducing the external experiments

All external results in `results/external/` were produced with the commands below. They ran on local Chromium (provider `local`). No external result has run on Steel yet.

## 1. BreakingWeb at the pinned commit

Requirements: Python 3.11 or later, `uv`, Node.js 22 or later, pnpm. BreakingWeb documents Node.js 24. Node.js 22 built and ran all seven environments in our runs.

```
git clone https://github.com/Arvid-pku/BreakingWeb.git
cd BreakingWeb
git checkout 2de159869c24ad4b4054c490606b54ebf39bd235
uv sync --python 3.11
pnpm -C breakingweb/environments install --frozen-lockfile
export BREAKINGWEB_CONTROLLER_SECRET=$(python3 -c "import secrets;print(secrets.token_urlsafe(24))")
.venv/bin/python -m uvicorn breakingweb.app:app --host 127.0.0.1 --port 8080
```

The first start builds the seven frontends. Wait until `curl http://127.0.0.1:8080/health` reports `"environments":7`.

The backend keeps every session in memory, about 10 MB each. Restart it before each experiment. In our runs, about 600 accumulated sessions reached 5.9 GB and the kernel stopped the process. The P0-B run that was in progress then was discarded and run again on a fresh backend.

BreakingWeb is not modified. P0-A uses its own intervention variants. P0-B adds DOM faults in the browser only, through a Playwright init script. The server, the tasks and the evaluator stay unchanged.

## 2. TracePilot experiments

From the TracePilot repository, on branch `experimental/external-validation`:

```
pnpm install
export BREAKINGWEB_URL=http://127.0.0.1:8080
export BREAKINGWEB_COMMIT=2de159869c24ad4b4054c490606b54ebf39bd235

pnpm external:validate-faults            # P0-B fault validity: the oracle must complete 12/12
pnpm external:p0a --reps 5 --concurrency 2 --out results/external/breakingweb-p0a-v2
pnpm external:p0b --reps 3
```

Later experiments (restart the BreakingWeb backend before each one):

```
SET=heldout pnpm external:validate-faults && pnpm external:p0b --set heldout --reps 3 --strategies B,S,D,D-C1C3,D-C1,D-C2   # H2 (amendments 4-6)
pnpm benchmark:heldout-c                                                                                                     # H1
SET=confirm pnpm external:validate-faults && pnpm external:p0b --set confirm --swap --reps 3 --strategies B,S,D,D-C1         # K1 (amendment 7)
pnpm benchmark:confirm-c1                                                                                                    # K2 (amendment 7)
pnpm calibrate:collect dev && pnpm calibrate:collect holdout && pnpm calibrate:report                                        # calibration (amendments 9-10)
pnpm tsx benchmarks/tracebench/run.ts adaptive-heldout                                                                      # E1 (amendment 11)
SET=adapt pnpm external:validate-faults && pnpm external:p0b --set adapt --reps 3 --strategies B,S,D,D-A1,D-A2,D-A1F,D-A1A2  # E2 (amendment 11)
pnpm adaptive:decision        # re-applies the amendment 11 rule to E1 and E2
pnpm external:summary         # rebuilds results/external/summary.json for the dashboard
pnpm llm:compare --seed 707   # LLM comparison (amendment 8): needs ANTHROPIC_API_KEY in .env.local; hard cap $5
```

The calibration collector refuses to overwrite collected data. Delete `results/calibration/<split>.jsonl` yourself to collect it again.

Each run writes `trials.jsonl`, `trials.csv` and `env.json` (TracePilot commit, dirty flag, BreakingWeb commit, provider, budgets). P0-B also writes `captures.json` (the Similo attributes and TracePilot fingerprints captured on the clean condition).

## 3. On Steel

The same commands accept `TP_PROVIDER=steel-cloud` or `steel-self-hosted` (see `docs/STEEL.md`). A cloud browser must reach the BreakingWeb server, so expose port 8080 through a tunnel and set `BREAKINGWEB_URL` to the tunnel URL. The BreakingWeb evaluator and session API are then also reachable through the tunnel; do not leave it open after the run.

## Pre-registration

The task selection, strategies, predictions and every change made after the first trial are in `docs/external/PREREGISTRATION.md`.
