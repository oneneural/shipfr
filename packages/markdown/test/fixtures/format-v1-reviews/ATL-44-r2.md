---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000102"
id: "ATL-44-r2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: approved
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
actor: "dana"
via: terminal
created_at: "2026-12-06T09:30:00Z"
seal: "hmac-sha256:51612e641e804947ac94ea9d610331a6bed505990dd6faff0c2a56fb7a344676"
---

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
3. Revoking deletes the token; the link then says the trip is no longer shared.
