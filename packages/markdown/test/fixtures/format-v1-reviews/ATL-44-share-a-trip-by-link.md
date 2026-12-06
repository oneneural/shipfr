---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000044"
id: "ATL-44"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Share a trip by link"
status: in_progress
created_at: "2026-12-03T09:00:00Z"
---

## Goal

Anyone with the link sees the trip, read-only, without an account.

## Acceptance criteria

- [x] AC-1 The link opens the trip without signing in.
- [x] AC-2 A revoked link says the trip is no longer shared.
- [ ] AC-3 ~~The link expires after seven days.~~
- [x] AC-4 The owner revokes the link from the trip page.

## Plan

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
3. Revoking deletes the token; the link then says the trip is no longer shared.
