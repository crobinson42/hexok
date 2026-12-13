import {
  assertSmsMessage,
  SmsError,
  type SmsMessage,
  SmsSender,
} from '@hexok/sms';
import { Adapter } from 'hexok';
import { consoleSink, type LogSink } from './log-sink.js';
import { courtesyPark, type ParkSink, smsParkInput } from './park.js';

export interface TwilioLike {
  messages: {
    create(body: {
      to: string;
      from: string;
      body: string;
    }): Promise<{ sid: string; dateCreated: Date | null }>;
  };
}

export interface TwilioSmsSenderConfig {
  readonly client: TwilioLike;
  readonly from: string;
  readonly logger?: LogSink;
  readonly quarantine?: ParkSink;
  /**
   * Log the raw provider error and put its text in `Rejected`. Off by default.
   * Twilio messages can quote the destination. A sensitive message ignores it.
   */
  readonly exposeProviderErrors?: boolean;
}

const retryAfterMs = 30000;

function field(error: unknown, key: 'code' | 'status' | 'message'): unknown {
  if (typeof error === 'object' && error !== null && key in error) {
    return (error as Record<string, unknown>)[key];
  }
  return undefined;
}

export class TwilioSmsSender extends Adapter(SmsSender) {
  readonly #client: TwilioLike;
  readonly #from: string;
  readonly #logger: LogSink;
  readonly #quarantine: ParkSink | undefined;
  readonly #exposeProviderErrors: boolean;

  constructor(config: TwilioSmsSenderConfig) {
    super();
    this.#client = config.client;
    this.#from = config.from;
    this.#logger = config.logger ?? consoleSink;
    this.#quarantine = config.quarantine;
    this.#exposeProviderErrors = config.exposeProviderErrors ?? false;
  }

  async send(message: SmsMessage): Promise<{ id: string; acceptedAt: Date }> {
    assertSmsMessage(message);
    try {
      const result = await this.#client.messages.create({
        to: message.to,
        from: this.#from,
        body: message.body,
      });
      return { id: result.sid, acceptedAt: result.dateCreated ?? new Date() };
    } catch (error) {
      const code = field(error, 'code');
      const status = field(error, 'status');
      const fields = { code, status, attempt: 1 };
      const text = field(error, 'message');
      const messageText =
        typeof text === 'string' ? text : 'Message was rejected';
      const expose = this.#exposeProviderErrors && !message.sensitive;
      if (expose) {
        this.#logger.error(
          error instanceof Error ? error : new Error(messageText),
          fields,
        );
      } else {
        this.#logger.error('sms: twilio send failed', fields);
      }
      if (code === 21610) throw SmsError.Unsubscribed();
      if (code === 21608 || code === 21211 || code === 21614) {
        throw SmsError.InvalidRecipient();
      }
      if (code === 20429 || status === 429) {
        const mapped = SmsError.RateLimited({ retryAfterMs });
        await courtesyPark(
          this.#quarantine,
          smsParkInput(message, mapped),
          this.#logger,
          expose,
        );
        throw mapped;
      }
      if (typeof status !== 'number' || status >= 500) {
        const mapped = SmsError.Unavailable({ retryAfterMs });
        await courtesyPark(
          this.#quarantine,
          smsParkInput(message, mapped),
          this.#logger,
          expose,
        );
        throw mapped;
      }
      throw expose ? SmsError.Rejected(messageText) : SmsError.Rejected();
    }
  }
}
