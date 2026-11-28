---
"@hexok/auth": patch
---

The README says how an app ends every session of a user, such as after a password reset. Deleting a list of sessions misses a login in progress. A version stored with the credential and compared in `resolving` does not.
