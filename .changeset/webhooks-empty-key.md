---
"@hexok/webhooks": patch
---

`verify` no longer accepts a signature made with an empty key. A secret that decodes to no bytes, such as `''` or `whsec_`, matches nothing, and `sign` throws for it. The sender does not sign with it. An endpoint with no other secret has its delivery retried until the secret is fixed. Check receivers and endpoint stores for empty secrets.
