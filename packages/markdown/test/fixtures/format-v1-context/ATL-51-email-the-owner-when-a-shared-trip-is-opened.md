---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000051"
id: "ATL-51"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Email the owner when a shared trip is opened"
status: in_progress
created_at: "2026-12-03T12:00:00Z"
priority: medium
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000050"
documents:
  - docs/sharing.md
  - docs/email-style.md
---

## Goal

The owner of a shared trip gets one email the first time each day that someone opens the link, so they know the link is used.

## Acceptance criteria

- [x] AC-1 Opening a shared link records the visit without signing in.
- [ ] AC-2 The owner gets at most one email a day for each link.
- [ ] AC-3 The owner turns these emails off from the trip page.

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated
