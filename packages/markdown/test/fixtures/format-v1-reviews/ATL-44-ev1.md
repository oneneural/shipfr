---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000201"
id: "ATL-44-ev1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
criteria:
  - id: "AC-1"
    text_sha256: "sha256:f4886769543fd1999cba36a585f8f05c6b5c3a31b36b4c0a37254703a91b8cf0"
  - id: "AC-4"
    text_sha256: "sha256:a64674d9b69c177191005f5b85cad48da02cf611291e1f73aa6321c64cf838b7"
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
outcome: passed
provenance: self_reported
source: "pnpm vitest run --project web test/share-link.test.ts"
execution: "ATL-44-e1"
commit: "4f1e2ab"
actor: "dana"
agent: "ship-cl"
via: "mcp claude-code"
session: "019b4a10-7c00-7000-8000-000000000a01"
created_at: "2026-12-06T10:40:00Z"
---

`pnpm vitest run --project web test/share-link.test.ts`: 14 passed. The share-link suite opens a link signed out (AC-1) and revokes one from the trip page (AC-4).
