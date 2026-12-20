import { Errors, Port } from 'hexok';

export interface EmailAddress {
  readonly email: string;
  readonly name?: string;
}

export interface EmailAttachment {
  readonly data: Buffer;
  readonly filename: string;
  readonly contentType: string;
}

export interface EmailMessage {
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly from: EmailAddress;
  readonly replyTo?: string;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly attachments?: readonly EmailAttachment[];
  readonly tags?: Readonly<Record<string, string>>;
  /**
   * Extra header fields, such as `In-Reply-To`, `References`, or `Auto-Submitted`.
   * Fields the message already models are refused: `From`, `To`, `Cc`, `Bcc`,
   * `Reply-To`, `Subject`, and the MIME fields `Content-Type`,
   * `Content-Transfer-Encoding`, and `MIME-Version`.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * A provider that dedupes on keys sends one email for one key. Reusing a key with different content throws `EmailError.KeyConflict`.
   */
  readonly idempotencyKey?: string;
  /** Keeps recipients, subject, and body out of quarantine and logs. Use it for one-time codes and reset links. */
  readonly sensitive?: boolean;
}

export interface EmailReceipt {
  readonly id: string;
}

export class EmailError extends Errors('email', {
  InvalidRecipient: { message: 'No recipient' },
  InvalidMessage: { message: 'Email needs text or html' },
  InvalidHeader: { message: 'Email header is not allowed' },
  Rejected: { message: 'Email was rejected' },
  KeyConflict: {
    message: 'Email idempotency key was already used with different content',
  },
  RateLimited: { message: 'Email provider rate limited the send' },
  Unavailable: { message: 'Email provider is unavailable' },
}) {}

export abstract class EmailSender extends Port('EmailSender') {
  abstract send(message: EmailMessage): Promise<EmailReceipt>;
}
