---
"@hexok/integration-events": patch
---

`IntegrationSubscriber` parks and drops data the message schema rejects when the contract package has its own copy of `hexok`. Before, the error went back to the queue as a failed delivery, and nothing was logged or parked by the subscriber. It now also matches an `Error` named `CodedError` with code `VALIDATION`. Other errors still follow the queue's retry rules.
