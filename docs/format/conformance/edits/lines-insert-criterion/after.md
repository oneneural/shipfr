---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000042"
id: "ATL-42"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Add email sign-in"
status: todo
created_at: "2026-11-29T10:05:00Z"
blocked: true
blocked_reason: "Waiting for the session design review"
priority: high
assignee: "claude-1"
labels:
  - backend
  - security
estimate:
  value: 3
  unit: points
due: "2026-12-15"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000031"
# Not a ShipFR key: kept exactly as written.
reviewer: "dana"
extensions:
  acme:
    cost_center: "eng-7"
---

## Goal

People sign in to Atlas with an email address and a one-time code.

## Acceptance criteria

- [ ] AC-1 A code sent to the address signs the person in.
- [ ] AC-2 A used or expired code is refused.
- [ ] AC-3 A third wrong code locks the address for a minute.

## Notes

The body is free Markdown. ShipFR v1 gives its headings no meaning and never rewrites it:

```yaml
---
status: done
---
```
