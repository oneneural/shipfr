---
schema_version: 1
name: "Atlas delivery"
description: "The software preset, with Specification and Validation left out."
states:
  - slug: triage
    label: "Triage"
    category: backlog
    next: [ready, canceled]
  - slug: ready
    label: "Ready"
    category: unstarted
    next: [in_progress, triage, canceled]
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, ready, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [done, in_progress, canceled]
    requires: [acceptance_criteria, definition_of_done]
  - slug: done
    label: "Done"
    category: done
    next: [ready]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [triage]
definition_of_done:
  - "Tests cover the change"
  - "The docs the change affects are updated"
---

Atlas is small enough to review and validate in one step. This text is for people: ShipFR shows it with the workflow and never parses it.
