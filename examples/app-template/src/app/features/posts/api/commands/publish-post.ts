import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { PostEntity } from '#data/entities/post.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import { InternalUseCase } from '#shared/internal-use-case.js';
import type { Membership } from '#shared/services/membership.js';
import type { PostRepository } from '../../ports/post-repository.js';
import type { CommitPublishedPost } from '../internal/commit-published-post.js';

/** `emailSubscribers` defaults to false. A missing `publishAt` publishes now. */
export const publishPostInput = z.object({
  id: z.string().min(1),
  emailSubscribers: z.boolean().default(false),
  publishAt: z.string().min(1).optional(),
});

export type PublishPostInput = z.infer<typeof publishPostInput>;

export class PublishPost extends AuthenticatedUseCase('posts.publish', {
  input: publishPostInput,
}) {
  constructor(
    private readonly deps: {
      posts: PostRepository;
      membership: Membership;
      commit: CommitPublishedPost;
    },
  ) {
    super();
  }

  async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: z.output<typeof publishPostInput>,
  ): Promise<PostEntity> {
    const post = await this.deps.posts.get(input.id);
    if (post === null) {
      throw DomainError.PostNotFound({ id: input.id });
    }
    await this.deps.membership.requireOrgMember(
      ctx.caller.userId,
      post.props.organizationId,
    );
    const publishAt = input.publishAt;
    const emailSubscribers = input.emailSubscribers;
    if (publishAt !== undefined && isFuture(publishAt)) {
      post.schedule({ publishAt, emailSubscribers });
      await this.deps.posts.save(post);
      return post;
    }
    return this.deps.commit.execute(InternalUseCase.call(), {
      id: input.id,
      emailSubscribers,
    });
  }
}

function isFuture(publishAt: string): boolean {
  const time = Date.parse(publishAt);
  if (!Number.isFinite(time)) {
    throw DomainError.PublishAtInvalid({ publishAt });
  }
  return time > Date.now();
}
