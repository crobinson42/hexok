import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { PostEntity } from '#data/entities/post.js';
import { DomainError } from '#data/errors/domain.js';
import { PostUnpublishedEvent } from '#data/events/post-unpublished.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';
import type { Membership } from '#shared/services/membership.js';
import type { PostRepository } from '../../ports/post-repository.js';

export const unpublishPostInput = z.object({
  id: z.string().min(1),
});

export type UnpublishPostInput = z.infer<typeof unpublishPostInput>;

export class UnpublishPost extends AuthenticatedUseCase('posts.unpublish', {
  input: unpublishPostInput,
}) {
  constructor(
    private readonly deps: {
      posts: PostRepository;
      membership: Membership;
      domainEvents: DomainEventPublisher;
    },
  ) {
    super();
  }

  async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: z.output<typeof unpublishPostInput>,
  ): Promise<PostEntity> {
    const post = await this.deps.posts.get(input.id);
    if (post === null) {
      throw DomainError.PostNotFound({ id: input.id });
    }
    await this.deps.membership.requireOrgMember(
      ctx.caller.userId,
      post.props.organizationId,
    );
    if (post.props.status === 'scheduled') {
      post.cancelSchedule();
      await this.deps.posts.save(post);
      return post;
    }
    post.unpublish();
    await this.deps.posts.save(post);
    await this.deps.domainEvents.publish(
      new PostUnpublishedEvent({
        postId: post.props.id,
        organizationId: post.props.organizationId,
        title: post.props.title,
      }),
    );
    return post;
  }
}
