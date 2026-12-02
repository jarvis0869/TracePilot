# ADR 0003: Abstain when a side effect is uncertain

Status: accepted

## Context

A timeout or a client error does not prove that an action failed. The server can commit a write and the client can still show an error. If the runtime retries a submit in that state, it can make a duplicate.

## Decision

Each action declares a risk class: read-only, idempotent or side-effecting. The engine records whether the input event was dispatched. It uses the Playwright call log for this. If a side-effecting action may have been dispatched and its postconditions are not observed, the runtime does not retry. It returns ABSTAINED with `indeterminate: true`. Element recovery for a side-effecting action is permitted only when nothing was dispatched. It also needs a higher score threshold.

## Consequences

- No duplicate side effects in the fixture benchmark.
- Some writes that did not commit (for example, a dropped request) are also reported as indeterminate. A person or the application must resolve them.
- Exactly-once execution needs help from the application, for example an idempotency key or a lookup endpoint. TracePilot does not claim exactly-once execution.
