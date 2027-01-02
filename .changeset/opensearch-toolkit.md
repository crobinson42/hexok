---
"@hexok/opensearch": minor
"hexok": patch
---

Add `@hexok/opensearch`, a toolkit for an application's own search adapters. `OpenSearchIndex.sync` copies rows and never leaves an older one, and one that can't be copied does not stop the others. Each shape of an index has an index of its own, which answers no search until it was filled. The catalog in `hexok` lists it.
