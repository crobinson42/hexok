import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';

type Published = {
  organizationId: string;
  eventId: string;
  endpointIds?: readonly string[];
  token: string;
  payload: unknown;
};

export class RecordingWebhooks {
  readonly published: Published[] = [];

  readonly webhooks: WebhookPublisher = {
    publish: async (input) => {
      this.published.push({
        organizationId: input.organizationId,
        eventId: input.eventId,
        ...(input.endpointIds === undefined
          ? {}
          : { endpointIds: input.endpointIds }),
        token: input.event.token,
        payload: input.event.payload,
      });
      return 'msg_test';
    },
  };
}
