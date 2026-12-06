/** The worker's URL check. HTTP does not start the sender. */
export type CheckWebhookUrl = (url: string) => Promise<void>;
