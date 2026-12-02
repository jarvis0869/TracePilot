# ADR 0004: Context as hard constraints, not only as weights

Status: accepted

## Context

During development, a decoy button ("Save settings draft") outside the settings dialog got a higher score than the real, renamed button ("Apply") inside it. Only the higher threshold for side-effecting actions stopped a wrong click.

## Decision

Before scoring, apply two filters:

1. When an `aria-modal` dialog is open, elements outside it are not admissible. ARIA defines that background as inert.
2. When the target's container (role and name) still exists, rank only candidates inside it. If the container is gone, search the whole page.

A candidate also needs identifying evidence: name similarity of at least 0.3, label similarity of at least 0.5, or matching stable attributes. Role and container alone cannot select an element.

## Consequences

- The decoy class of error is blocked by construction. The ablation `D-no-context` measures the effect.
- If an application moves the intended element out of a container that still exists, recovery abstains or fails. It does not search the whole page.
