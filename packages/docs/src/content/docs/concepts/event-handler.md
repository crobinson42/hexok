---
title: EventHandler
description: The work that follows one event. Ports come in through the constructor. handle receives the event.
---

An event handler is the work that follows one [event](/hexok/concepts/event/). You name the handler and pass the event class. `handle` receives an instance of that event. Ports, such as a mail sender, arrive through the constructor.

```ts
class EmailSubscribers extends EventHandler('posts.emailSubscribers', PostPublished) {}
```

Your application subscribes the handler. An in-memory dispatcher or a queue worker calls `handle` once it has the event.

## Why it exists

The use case that publishes a post is finished once the post is saved and the event is published. Emailing every subscriber can be slow, and it can run in another process. The handler is that second story. It stays tied to one event class, so `event.payload` is the published post and the compiler notices a handler pointed at a different event.

## How it's used

`EmailSubscribers` loads the subscriber list and sends one mail per address. `event.payload` has the post's id and title. A worker, or the API process, constructs the handler with its ports and calls `handle` after it has the event object.

```ts
class EmailSubscribers extends EventHandler('posts.emailSubscribers', PostPublished) {
  constructor(
    private readonly deps: {
      subscribers: SubscriberDirectory
      mail: MailSender
    },
  ) {
    super()
  }

  async handle(event: PostPublished): Promise<void> {
    const addresses = await this.deps.subscribers.list()
    for (const address of addresses) {
      await this.deps.mail.send(address, event.payload.title)
    }
  }
}
```

Annotate `event` with `PostPublished`. That is the class passed to `EventHandler`, and it is what types `payload`.

A queue delivers at least once, so `handle` can run twice for one event. Make the second run change nothing. Check the current state first, or pass an idempotency key built from the event's ids.

A process that shares the API's memory can pass the instance straight to `handle`. A worker in another process can parse with `handler.event.parse` when the message is that event's payload, or read a [catalog message](/hexok/concepts/event-catalog/), run `BlogEvents.parse`, and then call `handle`. Subscription, ack, and retry belong to that adapter. The application sets `maxDeliveries` on `subscribe`. The adapter enforces it. The lease stays on the adapter. The instance `token` and `event` are the same values as the statics.

## API

`EventHandler(token, event)` returns the class you extend. `token` is a string literal, the handler's name. `event` is an event class.

| Member | Role |
| --- | --- |
| `EmailSubscribers.token` | The name you passed in. The instance has the same `token`. |
| `EmailSubscribers.event` | The event class this handler receives. The instance has the same `event`. |
| `handle(event)` | Required. Annotate `event` with that class. Return `void` or `Promise<void>`. |
| `constructor` | Ports arrive on `deps`. The composition root passes `new EmailSubscribers({ subscribers, mail })`. |

The compiler reports a missing `handle`. One handler is bound to one event class. A second event is a second handler.

The consumer group is the handler's token, unless the class sets `static group`. The application reads that field when it subscribes the handler. Hexok does not read it.
