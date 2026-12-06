import { Adapter } from 'hexok';
import { PostEntity } from '#data/entities/post.js';
import { PostRepository } from '#features/posts/ports/post-repository.js';

type PostProps = ConstructorParameters<typeof PostEntity>[0];

export class InMemoryPosts extends Adapter(PostRepository) {
  readonly #rows = new Map<string, PostProps>();

  override async get(id: string): Promise<PostEntity | null> {
    const props = this.#rows.get(id);
    return props === undefined
      ? null
      : PostEntity.restore(structuredClone(props));
  }

  override async save(post: PostEntity): Promise<void> {
    this.#rows.set(post.props.id, structuredClone(post.toProps()));
    post.commit();
  }

  override async listDue(now: Date): Promise<readonly PostEntity[]> {
    const at = now.getTime();
    const due: PostEntity[] = [];
    for (const props of this.#rows.values()) {
      const post = PostEntity.restore(structuredClone(props));
      const publishAt = post.props.publishAt;
      if (
        post.props.status === 'scheduled' &&
        publishAt !== null &&
        Date.parse(publishAt) <= at
      ) {
        due.push(post);
      }
    }
    return due;
  }
}
