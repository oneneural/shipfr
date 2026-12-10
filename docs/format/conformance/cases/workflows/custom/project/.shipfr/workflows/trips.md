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
    category: started
    next: [idea, done]
  - slug: done
    label: "Done"
    category: done
    next: [booked]
---
