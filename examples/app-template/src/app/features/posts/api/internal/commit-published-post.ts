import type { UseCase } from 'hexok';
import type { PostEntity } from '#data/entities/post.js';
import { DomainError } from '#data/errors/domain.js';
import { PostPublishedEvent } from '#data/events/post-published.js';
import { InternalUseCase } from '#shared/internal-use-case.js';
import type { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';
import type { PostRepository } from '../../ports/post-repository.js';

/**
 * Mark a draft or scheduled post published and emit `postPublished`.
 * Callers pass `InternalUseCase.call()`. A future `publishAt` is not this use case.
 */
export class CommitPublishedPost extends InternalUseCase(
  'posts.commitPublished',
) {
  constructor(
    private readonly deps: {
      posts: PostRepository;
      domainEvents: DomainEventPublisher;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof InternalUseCase>,
    input: { id: string; emailSubscribers: boolean },
  ): Promise<PostEntity> {
    const post = await this.deps.posts.get(input.id);
    if (post === null) {
      throw DomainError.PostNotFound({ id: input.id });
    }
    post.publish();
    await this.deps.posts.save(post);
    await this.deps.domainEvents.publish(
      new PostPublishedEvent({
        postId: post.props.id,
        organizationId: post.props.organizationId,
        title: post.props.title,
        emailSubscribers: input.emailSubscribers,
      }),
    );
    return post;
  }
}
