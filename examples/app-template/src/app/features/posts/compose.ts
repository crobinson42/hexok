import type { EmailAddress, EmailSender } from '@hexok/email';
import type { Logger } from '@hexok/logger';
import type { SmsSender } from '@hexok/sms';
import type { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { SubscriberRepository } from '#shared/ports/subscriber-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';
import { CommitPublishedPost } from './api/commands/commit-published-post.js';
import { PublishPost } from './api/commands/publish-post.js';
import { SavePost } from './api/commands/save-post.js';
import { UnpublishPost } from './api/commands/unpublish-post.js';
import { EmailSubscribersHandler } from './event-handlers/email-subscribers.js';
import { EmailUnpublishedHandler } from './event-handlers/email-unpublished.js';
import { PostPublishedWebhookHandler } from './event-handlers/post-published-webhook.js';
import { SubscriberPostPublishedWebhookHandler } from './event-handlers/subscriber-post-published-webhook.js';
import { SubscriberPostUnpublishedWebhookHandler } from './event-handlers/subscriber-post-unpublished-webhook.js';
import type { PostRepository } from './ports/post-repository.js';
import { PublishDuePosts } from './scheduled/publish-due-posts.js';
import { Membership } from './services/membership.js';

/** Ports the posts use cases share. `logger` is here because `PublishDuePosts` logs and does not send. */
export type PostsDeps = {
  posts: PostRepository;
  users: UserRepository;
  organizations: OrganizationRepository;
  domainEvents: DomainEventPublisher;
  logger: Logger;
};

/** Mail, SMS, and webhooks. HTTP omits this, so it never reads the mail env. */
export type PostDelivery = {
  subscribers: SubscriberRepository;
  email: EmailSender;
  sms: SmsSender;
  from: EmailAddress;
  webhooks: WebhookPublisher;
};

export type PostsCore = ReturnType<typeof postsCore>;
export type PostsDelivery = ReturnType<typeof postsDelivery>;

export function composePosts(deps: PostsDeps): PostsCore;
export function composePosts(
  deps: PostsDeps & { readonly delivery: PostDelivery },
): PostsCore & PostsDelivery;
export function composePosts(
  deps: PostsDeps & { readonly delivery?: PostDelivery },
): PostsCore & PostsDelivery {
  const core = postsCore(deps);
  if (deps.delivery === undefined) return core as PostsCore & PostsDelivery;
  return { ...core, ...postsDelivery(deps.logger, deps.delivery) };
}

function postsCore(deps: PostsDeps) {
  const membership = new Membership({ users: deps.users });
  const commit = new CommitPublishedPost({
    posts: deps.posts,
    domainEvents: deps.domainEvents,
  });
  return {
    savePost: new SavePost({
      posts: deps.posts,
      membership,
      organizations: deps.organizations,
    }),
    publishPost: new PublishPost({
      posts: deps.posts,
      membership,
      commit,
    }),
    unpublishPost: new UnpublishPost({
      posts: deps.posts,
      membership,
      domainEvents: deps.domainEvents,
    }),
    commitPublishedPost: commit,
    publishDuePosts: new PublishDuePosts({
      posts: deps.posts,
      commit,
      logger: deps.logger,
    }),
  };
}

function postsDelivery(logger: Logger, delivery: PostDelivery) {
  const channel = {
    subscribers: delivery.subscribers,
    email: delivery.email,
    sms: delivery.sms,
    from: delivery.from,
    logger,
  };
  return {
    emailSubscribers: new EmailSubscribersHandler(channel),
    emailUnpublished: new EmailUnpublishedHandler(channel),
    postPublishedWebhook: new PostPublishedWebhookHandler({
      webhooks: delivery.webhooks,
    }),
    subscriberPostPublishedWebhook: new SubscriberPostPublishedWebhookHandler({
      webhooks: delivery.webhooks,
    }),
    subscriberPostUnpublishedWebhook:
      new SubscriberPostUnpublishedWebhookHandler({
        webhooks: delivery.webhooks,
      }),
  };
}
