# EventHandler

An event handler is the work that follows one event. Name the handler and pass the event class. `handle` receives an instance of that event. Ports, such as a mail sender, arrive through the constructor.

```ts
class EmailSubscribers extends EventHandler('posts.emailSubscribers', PostPublished) {}
```

The application subscribes the handler. An in-process dispatcher or a queue worker calls `handle` once it has the event. The handler does not subscribe itself.

## Why it exists

The use case that publishes a post is finished once the post is saved and the event is published. Emailing every subscriber can be slow, and it can run in another process. The handler is that second story. It stays tied to one event class, so `event.payload` is the published post and the compiler notices a handler pointed at a different event.

## How to use it

`EmailSubscribers` loads the subscriber list and sends one mail per address. `event.payload` has the post's id and title.

```ts
class EmailSubscribers extends EventHandler('posts.emailSubscribers', PostPublished) {
  constructor(
    private readonly deps: {
      subscribers: SubscriberDirectory;
      mail: MailSender;
    },
  ) {
    super();
  }

  async handle(event: PostPublished): Promise<void> {
    const addresses = await this.deps.subscribers.list();
    for (const address of addresses) {
      await this.deps.mail.send(address, event.payload.title);
    }
  }
}
```

Annotate `event` with `PostPublished`. An unannotated `handle(event)` is implicit `any`. Keep `handle` a method.

A queue delivers at least once, so `handle` can run twice for one event. Make the second run change nothing. Check the current state first, or pass an idempotency key built from the event's ids, such as `posts.published:<postId>:<subscriberId>`.

A process that shares the API's memory can pass the instance straight to `handle`. A worker in another process parses first. Use `handler.event.parse` when each event has its own topic, and the message is that event's payload. Use `BlogEvents.parse` when one topic carries `{ key, payload }` messages for the whole catalog. Subscription, ack, and retry belong to that adapter. The application sets `maxDeliveries` on `subscribe`. The adapter enforces it. The lease stays on the adapter. The instance `token` and `event` are the same values as the statics.

One handler is bound to one event class. A second event is a second handler.

The consumer group is the handler's token, unless the class sets `static group`. The application reads that field when it subscribes the handler. Hexok does not read it. Same group string is one competing consumer set only for a real broker. Different groups each receive the event. An in-memory adapter may ignore the group.

## API

`EventHandler(token, event)` returns the class you extend. `token` is a string literal, the handler's name. `event` is an event class.

| Member | Role |
| --- | --- |
| `EmailSubscribers.token` | The name you passed in. The instance has the same `token`. |
| `EmailSubscribers.event` | The event class this handler receives. The instance has the same `event`. |
| `handle(event)` | Required. Annotate `event` with that class. Return `void` or `Promise<void>`. |
| `constructor` | Ports arrive on `deps`. Call `super()`. The composition root passes `new EmailSubscribers({ subscribers, mail })`. |

The compiler reports a missing `handle`. The factory records the token and the event class. It takes no consumer-group argument.
