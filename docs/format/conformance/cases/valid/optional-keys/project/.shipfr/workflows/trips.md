---
schema_version: 1
name: "Trips"
states:
  - slug: idea
    label: "Idea"
    category: backlog
    next: any
  - slug: booked
    label: "Booked"
    category: done
    next: [idea]
extensions:
  acme:
    ticket: "T-7"
---
