# ADR 0002: Explicit transition table instead of XState

Status: accepted

## Context

The action lifecycle has 14 states and a fixed set of edges. It has no parallel or nested states. Each transition must go into a trace with a timestamp and a causal link.

## Decision

Use a typed transition table (`packages/core/src/machine.ts`, about 100 lines). Every transition is checked against the table. A hard cap on transitions per action stops loops even if a budget is set incorrectly.

## Consequences

- No runtime dependency. The table is easy to test and to show in a trace.
- If the lifecycle needs parallel or nested states later, XState is the better choice.
