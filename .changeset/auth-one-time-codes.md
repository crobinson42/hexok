---
"@hexok/auth": minor
---

Adds one-time codes: the `OneTimeCodes` port, its rules, and `MemoryOneTimeCodes`. It makes, stores, and checks a 6 to 10 digit code or a link code, for sign-in without a password or to confirm a phone number. The app sends the code. Nothing that existed changes. Upgrade `@hexok/auth-redis` and `@hexok/auth-jose` together with it.
