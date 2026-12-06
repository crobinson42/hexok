import type { SmsMessage, SmsReceipt } from '@hexok/sms';
import { SmsSender } from '@hexok/sms';
import { Adapter } from 'hexok';

export class RecordingSms extends Adapter(SmsSender) {
  readonly sent: SmsMessage[] = [];
  fail: Error | undefined;

  override async send(message: SmsMessage): Promise<SmsReceipt> {
    if (this.fail !== undefined) throw this.fail;
    this.sent.push(message);
    return { id: 'test', acceptedAt: new Date() };
  }
}
