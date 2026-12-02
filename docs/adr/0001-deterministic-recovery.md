# ADR 0001: Deterministic recovery before model-based recovery

Status: accepted

## Context

When a recorded locator fails, the runtime must choose another element or stop. A language model can propose candidates. But its output is not reproducible, it is hard to explain, and it costs time and money for each call.

## Decision

The core recovery algorithm is deterministic and has no model dependency. It scores candidates with a weighted sum of similarity features. Each feature contribution is recorded. Hard constraints and abstention rules come before any action. A model adapter may be added later. Its proposals must pass the same constraints, policy and postcondition checks.

## Consequences

- The same page state always gives the same decision. Tests and benchmarks are reproducible.
- Every decision has a per-feature explanation.
- The algorithm cannot map labels with no lexical overlap ("Save settings" to "Apply"). It abstains in these cases.
