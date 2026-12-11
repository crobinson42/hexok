---
"@hexok/auth-redis": patch
---

The README says that with AOF on, the `default` user needs command and key rules, even when it is off. Redis checks each `MULTI`/`EXEC` in the AOF against that user on restart. Without the rules it drops every session `open` since the last rewrite.
