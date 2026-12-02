# TracePilot

Fault-tolerant execution runtime for browser agents, built on Playwright and Steel.

Status: work in progress. Phase 1 (local runtime, fixtures, deterministic recovery) is implemented and tested. The Steel provider is implemented and unit-tested with a mocked Steel API; it is not yet verified against a live Steel session. TraceBench and the dashboard are not yet implemented. The full README comes with the documentation milestone.

```
pnpm install
pnpm test
pnpm demo
```

License: MIT.
