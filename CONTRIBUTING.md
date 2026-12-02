# Contributing

1. Install Node.js 20 or later and pnpm 10.
2. Run `pnpm install`.
3. Run `pnpm typecheck` and `pnpm test` before you open a pull request.
4. Add a test for each bug fix. Real-browser tests go in `tests/integration`.
5. Do not change recovery thresholds with held-out task results. Use the dev tasks only.
6. Do not edit files in `results/` by hand. Run the benchmark again and commit its output.
