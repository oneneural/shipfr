---
id: ATL-1
title: Sign in by email
status: In Progress
assignee:
  - '@ship-cl'
created_date: '2026-11-20T09:00:00Z'
updated_date: '2026-11-28T16:30:00Z'
labels:
  - auth
  - email
milestone: m-1
dependencies:
  - ATL-2
references:
  - decision-1
  - ATL-2
  - docs/research/notes.md
  - docs/design/flow.svg
documentation:
  - doc-1
modified_files:
  - src/sign-in.ts
  - src/email.ts
priority: high
type: feature
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
People sign in with an email address and a one-time code.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A code requested on the sign-in page arrives by email
- [ ] #2 A used code is refused
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 The guide says how to sign in
<!-- DOD:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
ship-cl, 2026-11-21. Two subtasks, then the page.

## Open points

1. Which provider: decision-1.

### Codes

Six digits, valid for ten minutes.

```md
## Not a heading of the plan
```
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-11-22 ship-cord-1: started.

### Checks

2026-11-28 ship-cl: the send works in test mode.
<!-- SECTION:NOTES:END -->
