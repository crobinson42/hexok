---
"@hexok/preflight": minor
---

Add `@hexok/preflight`: `preflight(checks)` runs startup checks at once, each with a time limit, and rejects with a `PreflightError` that names every failure. It resolves with what the checks returned. `optional` checks warn instead.
