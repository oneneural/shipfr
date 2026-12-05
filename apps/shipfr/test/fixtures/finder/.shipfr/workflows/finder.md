---
schema_version: 1
name: "Finder"
description: "A backlog state whose label is not its slug, for the search tests."
states:
  - slug: someday
    label: "Someday maybe"
    category: backlog
    next: any
  - slug: todo
    label: "To Do"
    category: unstarted
    next: any
  - slug: done
    label: "Done"
    category: done
    next: any
---
