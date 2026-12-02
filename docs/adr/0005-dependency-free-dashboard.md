# ADR 0005: Static dashboard without a front-end build chain

Status: accepted

## Context

The dashboard shows recorded traces and benchmark trials, and it starts live demo runs. React, Vite, Tailwind and a chart library would add a build step and many transitive dependencies for about ten views.

## Decision

The Fastify server (already a dependency) serves one HTML page, one CSS file and one JavaScript module. Charts are hand-written SVG. Colors come from a validated categorical palette. The page reads only `/api/*`, which reads only `.tracepilot/runs/` and `results/`. The server binds to 127.0.0.1 because the demo endpoint starts browser sessions.

## Consequences

- No new runtime dependencies and no build step. `pnpm dashboard` starts it.
- The page script has no type checking. `pnpm screenshots` drives every view in a real browser and fails on any console error or failed request.
- Interactive features are limited to what plain DOM code can do with little code: tooltips, filters and links.
- Traces are JSON files, not SQLite. This is enough for one developer. A shared deployment would need a database.
