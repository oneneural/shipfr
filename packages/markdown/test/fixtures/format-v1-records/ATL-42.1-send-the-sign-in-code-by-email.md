---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000421"
id: "ATL-42.1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Send the sign-in code by email"
status: todo
created_at: "2026-12-03T16:00:00Z"
type: task
parent_uid: "019b3fa1-2ce8-7000-8000-000000000042"
milestone_uid: "019b3fa1-2ce8-7000-8000-0000000000a1"
documents:
  - decisions/decision-3-send-sign-in-codes-through-one-email-provider.md
---

## Goal

The code reaches the inbox within a minute.

## Acceptance criteria

- [ ] AC-1 A code requested on the sign-in page arrives by email.

## Notes

2026-12-03 dana: The provider is settled in decision-3.

2026-12-04 ship-cl: Sent through the provider's test mode; real sends wait for the key.
