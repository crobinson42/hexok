---
"@hexok/oauth-server-oidc-provider": patch
---

The rate limiter's keys hold a hash of the client's address instead of the address. Counts start again once, when you deploy it.
