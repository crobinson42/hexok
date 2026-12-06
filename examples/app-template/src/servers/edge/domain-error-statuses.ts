import type { domainErrorDefs } from '#data/errors/domain.js';

type DomainCode = keyof typeof domainErrorDefs;

/**
 * The HTTP status for each domain error. Every code needs an entry, so a new
 * `DomainError` code fails type-check here. `null` keeps the error from
 * clients: it is sent as `INTERNAL`.
 */
export const domainErrorStatuses = {
  PostNotFound: 404,
  AlreadyPublished: 409,
  NotPublished: 409,
  NotScheduled: 409,
  PublishAtInvalid: 400,
  ChannelsRequired: 400,
  ChannelsInvalid: 400,
  SmsRequiresPhone: 400,
  WebhookRequiresUrl: 400,
  WebhookUrlRejected: 400,
  Unauthenticated: 401,
  InvalidCredentials: 401,
  SignInRequired: 401,
  UserNotFound: 404,
  OrganizationNotFound: 404,
  UserAlreadyExists: 409,
  AlreadyMember: 409,
  NotAMember: 403,
  InternalCallerRequired: null,
} as const satisfies Record<DomainCode, number | null>;

export type ClientDomainCode = {
  [K in DomainCode]: (typeof domainErrorStatuses)[K] extends number ? K : never;
}[DomainCode];
