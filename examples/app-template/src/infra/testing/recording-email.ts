import type { EmailMessage, EmailReceipt } from '@hexok/email';
import { EmailSender } from '@hexok/email';
import { Adapter } from 'hexok';

export class RecordingEmail extends Adapter(EmailSender) {
  readonly sent: EmailMessage[] = [];
  /** Thrown once, then cleared, so a later recipient still receives mail. */
  fail: Error | undefined;

  override async send(message: EmailMessage): Promise<EmailReceipt> {
    if (this.fail !== undefined) {
      const error = this.fail;
      this.fail = undefined;
      throw error;
    }
    this.sent.push(message);
    return { id: 'test' };
  }
}
