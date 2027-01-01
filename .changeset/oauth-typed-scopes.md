---
"@hexok/oauth-server": minor
---

`Connections` keeps the types of your scopes: `getRequest`, `listApps`, and `resolve` return them instead of `string`. `getRequest` also leaves out a scope you stopped offering.
