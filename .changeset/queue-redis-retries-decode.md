---
"@hexok/queue-redis": minor
---

Set `message.retries` on every message, and make a decode failure follow `onError` and `maxDeliveries` when you pass `decode`.

`retries` counts the `{ retryInMs }` replacements before an entry. The replacement's delayed member id becomes `<uuid>.<retries>` when the count is above 0, and the promote script writes a `retries` field to the entry. An entry with 0 retries has no field, so it is byte for byte what 4.1 wrote. A missing or invalid field reads as 0. A 4.1 or earlier process promotes a replacement without the field, so the count restarts at 0 for that entry and nothing is lost.

Passing `decode`, even `JSON.parse`, opts into retry semantics. A decode error counts as a handler throw: the handler is not called, `onError` picks the disposition, and the entry is delivered again until `maxDeliveries`. At the ceiling the queue logs `queue: deliveries exhausted` and parks `{ reason: 'decode-failed', raw }` (`{ reason: 'decode-failed', sensitive: true }` for a sensitive entry) with `attempts`, then acks. `'unlimited'` never parks. Before, a custom `decode` that threw acked and parked the entry at once, so a wrong key lost every entry the subscriber read. The default `decode` still parks and acks at once. Set `onError: 'drop'` to keep the old first-failure ack, without the park.

This release requires `@hexok/queue` 2.1.0 for the `retries` type. Changesets raises that range in this release.

A decode failure of an entry that is not sensitive now logs `queue: decode failed` with what `decode` threw as `cause`, so a thrown value that is not an `Error` stays visible.
