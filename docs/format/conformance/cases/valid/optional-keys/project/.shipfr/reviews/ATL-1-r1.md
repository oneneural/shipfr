---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000311"
id: "ATL-1-r1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
decision: override
plan_revision: null
move:
  from: todo
  to: done
refused:
  - code: "transition.gate_failed"
    message: "The acceptance criteria are not all checked."
reason: "The trip is booked; the list was never updated."
actor: "dana"
agent: "builder"
via: "mcp claude-code"
session: "019b3fa1-2ce8-7000-8000-000000000901"
created_at: "2026-12-01T09:00:00Z"
seal: "hmac-sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
extensions:
  acme:
    ticket: "T-7"
---
