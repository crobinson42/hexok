---
"@hexok/catch-up": minor
"hexok": patch
---

Add `@hexok/catch-up`. `CatchUp` repairs a read model or a search index that missed an event, from a checkpoint, and fills a new one the same way. What fails is set aside and tried again. `removeLeftovers` removes copies whose row is gone. `hexok check` lets the domain import it.
