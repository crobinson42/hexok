---
title: Event
description: A named fact with a typed payload. new trusts the payload. parse checks unknown input.
---

An event is a fact the application records, such as "this post was published." You name it and give it the schema of its payload. `new` stores a payload you already typed. `parse` checks an unknown value and then constructs the event.

```ts
const postPublishedSchema = z.object({
  postId: z.string(),
  title: z.string(),
})

class PostPublished extends Event('posts.published', postPublishedSchema) {}
```

Register the class on an [event catalog](/hexok/concepts/event-catalog/) when a publisher and a subscriber need to agree on the set. An [event handler](/hexok/concepts/event-handler/) performs the work that follows from one event.

## Why it exists

Publishing a post saves the post. Emailing subscribers is a consequence, and it is a different story: it can fail, retry, and run in another process without changing whether the post is published. The event is the fact the use case records. The handler is where the email happens. The payload schema keeps that fact the same shape on both sides.

## How it's used

The use case constructs the event from the post it just saved and hands it to a publisher port. The handler later reads `event.payload`.

```ts
await events.publish(
  new PostPublished({
    postId: post.props.id,
    title: post.props.title,
  }),
)
```

`new PostPublished(...)` trusts that object. When the payload arrives as unknown JSON, the boundary uses `PostPublished.parse(value)`, or the catalog's `parse` for a `{ key, payload }` message.

The payload carries ids and the few facts a handler needs. It is not a copy of the entity. A handler that needs current data loads it by id, because the entity can change before the handler runs.

The string `'posts.published'` is the event's token. It is `<feature>.<past tense>`. A catalog map key, such as `postPublished`, is a separate name. The catalog page covers that split.

## API

`Event(token, schema)` returns the class. `token` is a string literal. `schema` is a [Standard Schema](https://standardschema.dev) or a [Schema](/hexok/concepts/schema/) class. A Schema class is stored as its definition.

The class has the type `EventClass<Token, S>`, and an instance has the type `EventObject<Token, S>`. A `.d.ts` file that exports an event prints those names, not the class body. It still prints the schema type.

| Member | Role |
| --- | --- |
| `PostPublished.token` | The name you passed in. |
| `PostPublished.schema` | The payload schema. |
| `new PostPublished(payload)` | Stores `payload`. The constructor expects the schema's output type. |
| `PostPublished.parse(value)` | Checks `value` and returns an instance of the class you called it on. |
| `event.token` | The same literal as the static token. |
| `event.payload` | The payload. |

A rejected `parse` throws a [coded error](/hexok/concepts/error/coded/) with code `VALIDATION` and the message `hexok: posts.published validation failed`.

Override `parse` when the boundary needs to preprocess the value. Callers can tell two event classes apart with `instanceof` or by comparing `event.token`.

## Events between applications

An event is internal to one application. Two processes of that application, such as an API and its worker, share it. When another application that deploys on its own consumes the fact, the fact is a contract. [`@hexok/integration-events`](/hexok/packages/integration-events/) defines versioned messages for that case. Its `Message` is an `Event` with a version. Map a domain event to an integration event at the edge. Do not publish the domain event.
