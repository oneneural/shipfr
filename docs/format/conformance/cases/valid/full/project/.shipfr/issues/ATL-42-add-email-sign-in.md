---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000042"
id: "ATL-42"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Add email sign-in"
status: in_progress
created_at: "2026-11-29T10:05:00Z"
type: feature
milestone_uid: "019b3fa1-2ce8-7000-8000-0000000000a1"
epic_uid: "019b3fa1-2ce8-7000-8000-0000000000b1"
cycle_uid: "019b3fa1-2ce8-7000-8000-0000000000c1"
release_uid: "019b3fa1-2ce8-7000-8000-0000000000d1"
blocked: true
blocked_type: decision
blocked_reason: "Waiting for the session design review"
blocked_owner: "dana"
blocked_next_action: "Approve the session lifetime"
priority: high
assignee: "dana"
delegate: "claude-1"
labels:
  - backend
  - security
estimate:
  value: 3
  unit: points
due: "2026-12-15"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000031"
  - project_uid: "019b3fa1-2ce8-7000-8000-000000000101"
    issue_uid: "019b3fa1-2ce8-7000-8000-000000000107"
related:
  - "019b3fa1-2ce8-7000-8000-000000000043"
documents:
  - docs/sign-in.md
rank: "U"
# Not a ShipFR key: kept exactly as written, and noted.
reviewer: "dana"
extensions:
  acme:
    cost_center: "eng-7"
---

## Goal

People sign in to Atlas with an email address and a one-time code, as [the sign-in note](docs/sign-in.md) says. A wiki link reaches it too: [[sign-in]].

## Acceptance criteria

- [x] AC-1 A code sent to the address signs the person in.
- [ ] AC-2 A used or expired code is refused.
- [ ] AC-3 ~~Codes are sent by text message too.~~

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated

## Plan

1. Store a hash of each code with its expiry.
2. Send the code through the email provider.

## Notes

2026-11-30 dana: The provider is chosen.

Only the sections above have a meaning. This list is an ordinary task list:

- [ ] Ask about link previews
