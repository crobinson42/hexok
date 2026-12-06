import type { Logger } from '@hexok/logger';
import type { UseCase } from 'hexok';
import type { InternalUseCase } from '#shared/internal-use-case.js';
import { ScheduledUseCase } from '#shared/scheduled-use-case.js';
import type { CommitPublishedPost } from '../api/commands/commit-published-post.js';
import type { PostRepository } from '../ports/post-repository.js';

/**
 * Every minute, publish posts whose `publishAt` has passed.
 * Register with `schedule.register(job.registration())`.
 * A thrown post is logged and left for the next tick when it is still scheduled.
 */
export class PublishDuePosts extends ScheduledUseCase('posts.publishDue', {
  name: 'publish-due-posts',
  cron: '* * * * *',
  timezone: 'UTC',
}) {
  constructor(
    private readonly deps: {
      posts: PostRepository;
      commit: CommitPublishedPost;
      logger: Logger;
    },
  ) {
    super();
  }

  async execute(ctx: UseCase.Ctx<typeof InternalUseCase>): Promise<number> {
    const due = await this.deps.posts.listDue(new Date());
    let published = 0;
    for (const scheduled of due) {
      if (ctx.signal?.aborted) break;
      try {
        const current = await this.deps.posts.get(scheduled.props.id);
        if (current === null || current.props.status !== 'scheduled') continue;
        await this.deps.commit.execute(ctx, {
          id: current.props.id,
          emailSubscribers: current.props.emailSubscribers,
        });
        published += 1;
      } catch (error) {
        this.deps.logger.error(
          error instanceof Error ? error : new Error('publish due post failed'),
          { postId: scheduled.props.id },
        );
      }
    }
    return published;
  }
}
