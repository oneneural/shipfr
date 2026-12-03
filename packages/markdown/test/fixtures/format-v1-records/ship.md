---
schema_version: 1
name: "ShipFR delivery"
description: "Backlog.md's five statuses plus Canceled, with M2's gates."
states:
  - slug: backlog
    label: "Backlog"
    category: backlog
    next: [todo, canceled]
  - slug: todo
    label: "To Do"
    category: unstarted
    next: [in_progress, backlog, canceled]
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, todo, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [done, in_progress, canceled]
    requires: [acceptance_criteria, definition_of_done]
  - slug: done
    label: "Done"
    category: done
    next: [todo]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [backlog]
---

The coordinator refines a task in To Do and an executor claims it to start; Review needs every acceptance criterion checked. Imported issues keep the states they had in Backlog.md, and archived tasks are Canceled.
