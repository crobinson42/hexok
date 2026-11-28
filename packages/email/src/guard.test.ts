import { describe, expect, it } from 'vitest';
import { EmailError, type EmailMessage } from './email.js';
import { assertEmailMessage } from './guard.js';

const message = (patch: Partial<EmailMessage>): EmailMessage => ({
  to: ['a@example.com'],
  from: { email: 'from@example.com' },
  subject: 'Hi',
  text: 'body',
  ...patch,
});

function refusal(patch: Partial<EmailMessage>): unknown {
  try {
    assertEmailMessage(message(patch));
  } catch (error) {
    return error;
  }
  throw new Error('expected assertEmailMessage to throw');
}

describe('assertEmailMessage', () => {
  it('rejects empty recipients and a message with neither text nor html', () => {
    expect(() => assertEmailMessage(message({ to: [] }))).toThrow(EmailError);
    expect(() => assertEmailMessage(message({ to: ['  '] }))).toThrow(
      EmailError.InvalidRecipient(),
    );
    expect(() => assertEmailMessage(message({ text: '  ' }))).toThrow(
      EmailError.InvalidMessage(),
    );
    expect(() => assertEmailMessage(message({ text: 'ok' }))).not.toThrow();
    const htmlOnly: EmailMessage = {
      to: ['a@example.com'],
      from: { email: 'from@example.com' },
      subject: 'Hi',
      html: '<p>ok</p>',
    };
    expect(() => assertEmailMessage(htmlOnly)).not.toThrow();
  });
});

describe('assertEmailMessage headers', () => {
  it('accepts threading and auto-reply headers', () => {
    expect(() =>
      assertEmailMessage(
        message({
          headers: {
            'In-Reply-To': '<a@example.com>',
            References: '<a@example.com> <b@example.com>',
            'Auto-Submitted': 'auto-replied',
          },
        }),
      ),
    ).not.toThrow();
  });

  it.each([
    ['a line break in a value', { 'X-Note': 'a\r\nBcc: x@example.com' }],
    ['a bare line feed in a value', { 'X-Note': 'a\nb' }],
    ['a NUL in a value', { 'X-Note': 'a\0b' }],
    ['a space in a name', { 'X Note': 'a' }],
    ['a colon in a name', { 'X-Note:': 'a' }],
    ['an empty name', { '': 'a' }],
    ['a modeled field', { Subject: 'other' }],
    ['a modeled field in another case', { 'reply-TO': 'x@example.com' }],
    ['a MIME field', { 'Content-Type': 'text/plain' }],
    ['the same name twice', { 'X-Note': 'a', 'x-note': 'b' }],
  ])('rejects %s', (_label, headers) => {
    expect(refusal({ headers })).toMatchObject({
      code: 'InvalidHeader',
      message: 'Email header is not allowed: headers',
      data: undefined,
    });
  });

  it.each([
    ['a refused value', { 'X-Secret-Name': 'secret-value\r\n' }],
    ['a malformed name', { 'X-Secret-Name\r\nBcc': 'secret-value' }],
    [
      'a repeated name',
      { 'X-Secret-Name': 'secret-value', 'x-secret-name': 'secret-value' },
    ],
    ['a modeled name', { 'Reply-To': 'secret-value' }],
  ])('keeps the name and value out of the error for %s', (_label, headers) => {
    expect(String(refusal({ headers }))).not.toMatch(
      /secret|reply-to|bcc|[\r\n]/i,
    );
  });

  const unsafe = ['a\r\nBcc: x@example.com', 'a\rb', 'a\nb', 'a\0b'];
  const attachment = {
    data: Buffer.from('x'),
    filename: 'a.txt',
    contentType: 'text/plain',
  };

  describe.each<[string, (value: string) => Partial<EmailMessage>]>([
    ['subject', (subject) => ({ subject })],
    ['from.name', (name) => ({ from: { email: 'from@example.com', name } })],
    ['from.email', (email) => ({ from: { email } })],
    ['replyTo', (replyTo) => ({ replyTo })],
    ['to', (to) => ({ to: ['a@example.com', to] })],
    ['cc', (cc) => ({ cc: ['a@example.com', cc] })],
    ['bcc', (bcc) => ({ bcc: ['a@example.com', bcc] })],
    [
      'attachments.filename',
      (filename) => ({ attachments: [{ ...attachment, filename }] }),
    ],
    [
      'attachments.contentType',
      (contentType) => ({ attachments: [{ ...attachment, contentType }] }),
    ],
  ])('%s', (field, patch) => {
    it.each(unsafe)('names the field and not the value: %j', (value) => {
      const error = refusal(patch(value));
      expect(error).toMatchObject({
        code: 'InvalidHeader',
        message: `Email header is not allowed: ${field}`,
        data: undefined,
      });
      expect(String(error)).not.toContain(value);
    });
  });

  it('accepts every modeled field without one, and line breaks in the bodies', () => {
    expect(() =>
      assertEmailMessage(
        message({
          from: { email: 'from@example.com', name: 'Ada Lovelace' },
          replyTo: 'reply@example.com',
          cc: ['cc@example.com'],
          bcc: ['bcc@example.com'],
          subject: 'Re: caf\u00e9\tmenu',
          text: 'one\r\ntwo',
          html: '<p>one</p>\n<p>two</p>',
          attachments: [attachment],
        }),
      ),
    ).not.toThrow();
  });
});
