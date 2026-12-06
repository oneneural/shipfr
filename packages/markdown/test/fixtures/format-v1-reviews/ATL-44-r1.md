---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000101"
id: "ATL-44-r1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: changes_requested
plan_revision: "sha256:ddb049c950c1137f798d4ebc3fdfc6ab85fc02497f0f6f33fb08a9748400ec3b"
reason: "Say what a revoked link shows."
actor: "dana"
via: web
created_at: "2026-12-06T09:00:00Z"
seal: "hmac-sha256:11d133ae3d6b5e39fb944308c7b8b1d2355d765262bf36fdb2b14639794aed68"
---

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
