---
"@hexok/oauth-server": minor
---

Add `@hexok/oauth-server`: let outside apps, such as Claude and ChatGPT, act for a person. `Connections` holds what an app asks for, what the person answers, and whether it still holds, with an optional account for each connection. The ports are `OAuthServer`, `ConnectionStore`, and `OAuthRecordStore`, with memory stores for tests.
