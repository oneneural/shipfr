---
schema_version: 1
name: "Trips"
states:
  - slug: idea
    label: "Idea"
    category: later
    next: any
  - slug: done
    category: done
    next: [gone]
---
