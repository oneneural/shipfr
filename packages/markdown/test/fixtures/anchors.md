---
defaults: &defaults
  priority: high
  labels: [backend]
copy: *defaults
owner: &owner "founder"
reviewer: *owner
status: ready
---

# Implement authentication service

## Objective

Provide authentication for application users.

## Acceptance criteria

- [ ] AC-1: Users can register and authenticate.
- [ ] AC-2: The approved OAuth flow works.

## Implementation notes

Record significant discoveries and deviations from the plan.
