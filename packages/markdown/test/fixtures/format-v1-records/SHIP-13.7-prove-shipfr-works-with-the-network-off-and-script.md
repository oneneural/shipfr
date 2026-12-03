---
schema_version: 1
uid: "c9c586c2-8dda-5f90-9e1f-73c7ce7bc128"
id: "SHIP-13.7"
project_uid: "019b4a2c-5f10-7000-8000-000000000001"
title: "Prove ShipFR works with the network off, and script the M1 journey"
status: done
created_at: "2026-12-02T11:40:56Z"
type: feature
assignee: "ship-cl5"
labels:
  - release
  - test
parent_uid: "5036aadd-7fd3-56a5-8f8e-137bccbf2ba4"
milestone_uid: "9c3839aa-0d33-5753-8e07-ddc8184c14c2"
blocked_by:
  - "1ee45219-b016-5d00-9a31-c53ed9a7a18f"
documents:
  - docs/doc-3-architecture-and-tech-stack.md
  - decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md
extensions:
  backlog:
    updated_date: "2026-12-02T20:38:48Z"
    ordinal: 293000
    references:
      - "decision-33"
    documentation:
      - "doc-3"
    modified_files:
      - ".github/workflows/release.yml"
      - "apps/shipfr/scripts/journey.ts"
      - "docs/m1-journey.md"
---

## Description

A check that runs the installed package with outbound network denied, so works offline and no hidden requests are proven, not assumed.

## Acceptance Criteria
- [x] AC-1 release:smoke runs its whole journey with outbound network denied except loopback (macOS sandbox-exec locally) and passes
- [x] AC-2 A test proves no code path makes an outbound request

## Implementation Plan

ship-cl5, 2026-12-03. Building at once (decision-34). Branch test/ship-13.7-offline-journey.

### Open points

1. Linux (Release workflow) network denial. A (recommended, taking it): try `unshare -rn`.

## Implementation Notes

2026-12-03 ship-cord-4: started early, in parallel (decision-34), against main 44f5518.

2026-12-03 ship-cl5: in Review. PR 40, branch test/ship-13.7-offline-journey, commit 70577a5.

## Final Summary

release:smoke now re-runs itself with outbound network denied except loopback and proves the denial first.
