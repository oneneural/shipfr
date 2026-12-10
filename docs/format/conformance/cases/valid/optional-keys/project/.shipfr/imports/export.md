---
schema_version: 1
source: json
namespace: export
records: data.issues
paths:
  "key": id
  "fields.summary": title
  "fields.status.name": status
statuses:
  "To Do": todo
---
