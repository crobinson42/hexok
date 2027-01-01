---
"@hexok/oauth-server-oidc-provider": patch
---

`fetch` answers 503 with `Retry-After` when the rate limiter cannot reach its store. It rejected, and a process that did not catch that ended.
