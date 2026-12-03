---
id: SHIP-13.7
title: Prove ShipFR works with the network off, and script the M1 journey
status: Done
assignee:
  - ship-cl5
created_date: '2026-12-02T11:40:56Z'
updated_date: '2026-12-02T20:38:48Z'
labels:
  - release
  - test
milestone: m-0
dependencies:
  - SHIP-13.6
references:
  - decision-33
documentation:
  - doc-3
modified_files:
  - .github/workflows/release.yml
  - apps/shipfr/scripts/journey.ts
  - docs/m1-journey.md
parent_task_id: SHIP-13
type: feature
ordinal: 293000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A check that runs the installed package with outbound network denied, so works offline and no hidden requests are proven, not assumed.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 release:smoke runs its whole journey with outbound network denied except loopback (macOS sandbox-exec locally) and passes
- [x] #2 A test proves no code path makes an outbound request
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
ship-cl5, 2026-12-03. Building at once (decision-34). Branch test/ship-13.7-offline-journey.

## Open points

1. Linux (Release workflow) network denial. A (recommended, taking it): try `unshare -rn`.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-03 ship-cord-4: started early, in parallel (decision-34), against main 44f5518.

2026-12-03 ship-cl5: in Review. PR 40, branch test/ship-13.7-offline-journey, commit 70577a5.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
release:smoke now re-runs itself with outbound network denied except loopback and proves the denial first.
<!-- SECTION:FINAL_SUMMARY:END -->
