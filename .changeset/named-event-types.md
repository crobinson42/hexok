---
"hexok": minor
---

`Event` returns the named type `EventClass<Token, S>`, its instances are `EventObject<Token, S>`, and `EventCatalog` returns `EventCatalogClass<Token, Events>`. All three are exported. A `.d.ts` file that exports an event or a catalog prints these names instead of each class body. An inferred catalog's declaration gets much smaller, and the TS7056 limit is harder to reach. Existing code compiles unchanged.
