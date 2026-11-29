---
status: review
zeta: last-alphabetically-but-second
title: "Keys keep their order"
x-custom-field: { nested: true, list: [1, 2] }
extensions:
  acme.dev:
    status: nested-status-is-not-the-status
    score: 0.5
"quoted key": value
? explicit key
: explicit value
---

# Implement authentication service

## Objective

Provide authentication for application users.

## Acceptance criteria

- [ ] AC-1: Users can register and authenticate.
- [ ] AC-2: The approved OAuth flow works.

## Implementation notes

Record significant discoveries and deviations from the plan.
