import { EventHandler } from 'hexok';
import { describe, expect, it } from 'vitest';
import { PostPublishedEvent } from '#data/events/post-published.js';
import { PostUnpublishedEvent } from '#data/events/post-unpublished.js';
import { assertDistinctHandlerGroups } from './distinct-handler-groups.js';

describe('assertDistinctHandlerGroups', () => {
  it('throws when two classes share a topic and group', () => {
    class First extends EventHandler(
      'posts.emailSubscribers',
      PostPublishedEvent,
    ) {
      handle(_event: PostPublishedEvent): void {}
    }
    class Second extends EventHandler(
      'posts.emailSubscribers',
      PostPublishedEvent,
    ) {
      handle(_event: PostPublishedEvent): void {}
    }
    expect(() =>
      assertDistinctHandlerGroups([new First(), new Second()]),
    ).toThrow(
      'First (posts.emailSubscribers) and Second (posts.emailSubscribers) both consume topic "posts.published" group "posts.emailSubscribers"',
    );
  });

  it('throws when two classes set the same static group on one event', () => {
    class First extends EventHandler(
      'posts.emailSubscribers',
      PostPublishedEvent,
    ) {
      static readonly group = 'shared';
      handle(_event: PostPublishedEvent): void {}
    }
    class Second extends EventHandler(
      'analytics.published',
      PostPublishedEvent,
    ) {
      static readonly group = 'shared';
      handle(_event: PostPublishedEvent): void {}
    }
    expect(() =>
      assertDistinctHandlerGroups([new First(), new Second()]),
    ).toThrow(/topic "posts\.published" group "shared"/);
  });

  it('allows different groups on one event and the same group on different events', () => {
    class Published extends EventHandler(
      'posts.emailSubscribers',
      PostPublishedEvent,
    ) {
      static readonly group = 'shared';
      handle(_event: PostPublishedEvent): void {}
    }
    class OtherPublished extends EventHandler(
      'analytics.published',
      PostPublishedEvent,
    ) {
      handle(_event: PostPublishedEvent): void {}
    }
    class Unpublished extends EventHandler(
      'posts.emailUnpublished',
      PostUnpublishedEvent,
    ) {
      static readonly group = 'shared';
      handle(_event: PostUnpublishedEvent): void {}
    }
    expect(() =>
      assertDistinctHandlerGroups([
        new Published(),
        new OtherPublished(),
        new Unpublished(),
        new Published(),
      ]),
    ).not.toThrow();
  });
});
