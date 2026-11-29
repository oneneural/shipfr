---
status: ready
labels:
  - backend
  -   spaced
  - "quoted"
flow_labels: [a, "b", 'c', {k: v}]
nested:
  - - inner
    - list
  - key: value
    other: [x, y]
empty_list: []
---

# Implement authentication service

## Objective

Provide authentication for application users.

## Acceptance criteria

- [ ] AC-1: Users can register and authenticate.
- [ ] AC-2: The approved OAuth flow works.

## Implementation notes

Record significant discoveries and deviations from the plan.
