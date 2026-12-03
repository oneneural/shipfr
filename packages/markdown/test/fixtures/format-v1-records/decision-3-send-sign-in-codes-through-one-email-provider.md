---
id: decision-3
title: "Send sign-in codes through one email provider"
date: "2026-12-03"
status: accepted
---

## Context

ATL-42 needs codes delivered within a minute, and the team has no mail server.

## Decision

Dana, 2026-12-03: "One transactional provider, chosen for delivery speed; no fallback provider yet."

## Consequences

ATL-42.1 sends through the provider's API. A second provider is a later decision.
