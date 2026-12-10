---
schema_version: 1
source: csv
namespace: tickets
delimiter: ";"
list_separator: ","
columns:
  "ID": id
  "Title": title
  "State": status
  "Priority": priority
  "Kind": type
  "Owner": assignee
  "Tags": labels
  "Customer": "?"
statuses:
  "Open": todo
  "Closed": done
priorities:
  "P1": high
  "P2": null
types:
  "Bug": bug
ids: keep
people:
  "u-1": "dana"
labels:
  "old": null
  "ux": "design"
fields:
  "Customer": extension
milestones: milestone
workflow: existing
origin:
  source_revision: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  started_at: "2026-12-01T08:00:00Z"
  completed_at: "2026-12-01T08:00:05Z"
extensions:
  acme:
    owner: "dana"
---
