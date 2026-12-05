---
"hexok": patch
---

`instanceof` narrows a union of events again. In 2.3.0 `EventObject` was an interface, and TypeScript kept every event in the union after an `instanceof` check. It is now a type alias. Declarations still print `EventObject<Token, S>`.
