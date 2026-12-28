# Port

A port is the contract a use case or an event handler calls. Name it with `Port` and declare the methods the caller needs. An adapter is the class that implements those methods.

```ts
abstract class PostRepository extends Port('PostRepository') {
  abstract get(id: string): Promise<Post | null>;
  abstract save(post: Post): Promise<void>;
}
```

## Why it exists

Publishing a post has to save the post and announce the fact. Those are two different jobs, and each can be done more than one way: memory in a test, a database in the API, a broker when a worker lives in another process. The use case names the jobs. The port is the name. The adapter is the current way the job is done, and it can be replaced without editing `execute`.

## How to use it

`PublishPost` asks a `PostRepository` for the post and asks a `BlogEventPublisher` to take the published-post event. It never imports a database client or a queue.

```ts
abstract class BlogEventPublisher extends Port('BlogEventPublisher') {
  abstract publish(event: EventInstance<typeof BlogEvents>): Promise<void>;
}

class PublishPost extends UseCase('posts.publish') {
  constructor(
    private readonly deps: {
      posts: PostRepository;
      events: BlogEventPublisher;
    },
  ) {
    super();
  }

  async execute(input: { id: string }): Promise<{ id: string }> {
    const post = await this.deps.posts.get(input.id);
    if (post === null) throw BlogError.PostMissing({ id: input.id });
    post.publish(new Date());
    await this.deps.posts.save(post);
    await this.deps.events.publish(
      new PostPublished({ postId: post.props.id, title: post.props.title }),
    );
    return { id: post.props.id };
  }
}
```

The methods are whatever this seam needs. A repository offers `get` and `save`. `get` returns `null` for a missing row, and the use case throws the catalog error. Name a port for what the caller needs, not for the technology. A publisher offers `publish`. A mail port offers `send`. A subscription port offers `subscribe`. Keep publishing and subscribing as two ports. `start` and `stop` stay on the adapter. The use case depends on the port class. The composition root passes adapters on `deps`: `new PublishPost({ posts, events })`.

Search for an existing port before adding one. A second seam is a second `Port(...)` call, even when the method names match.

## What is not a port

A port is a job with more than one implementation: memory in a test, Redis in the API, Resend for mail. Shared logic that has one correct implementation is an [application service](application-service.md), even though it calls ports. Requiring organization membership loads a user and runs `User.requireMember`. That script belongs in `features/posts/services/`. `Port('Membership')` lets an adapter skip the entity. Do not put that check on the request context either.

## API

`Port(token)` returns an abstract class. `token` is a string literal.

| Member | Role |
| --- | --- |
| `PostRepository.token` | The name you passed in. |
| Methods you declare | The contract. Mark them `abstract`. A subclass that leaves one unimplemented is a compile error. |

Each `Port(...)` call is its own class. A class that has the same methods but does not extend a port does not match its type. TypeScript does not tell apart two ports with the same members. Extend one port. One class cannot extend two ports.

The adapter reuses this token. `InMemoryPosts.token` is `'PostRepository'` when `InMemoryPosts` extends `Adapter(PostRepository)`. An adapter cannot redeclare a different literal.
