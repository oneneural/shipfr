---
schema_version: 1
name: "Atlas delivery"
description: "ADR 0012's delivery workflow, with a person's approval of the plan and observed evidence before Done."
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
    requires: [acceptance_criteria]
  - slug: done
    label: "Done"
    category: done
    next: [in_progress]
    requires: [plan_approval, observed_evidence]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [triage]
---

Done needs a person's approval of the plan as it stands and, for every acceptance criterion, passed evidence that someone other than the issue's own worker recorded. This text is for people: ShipFR shows it with the workflow and never parses it.
