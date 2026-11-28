import { EmailError, type EmailMessage } from './email.js';

/** RFC 5322 field name: printable ASCII except space and colon. */
const FIELD_NAME = /^[!-9;-~]+$/;

/** A line break or NUL in a value would start a new header or end the block. */
const UNSAFE_VALUE = /[\r\n\0]/;

/** Fields `EmailMessage` already models, and the MIME fields the adapter builds. Lowercase. */
const MODELED = new Set([
  'from',
  'to',
  'cc',
  'bcc',
  'reply-to',
  'subject',
  'content-type',
  'content-transfer-encoding',
  'mime-version',
]);

function blanks(values: readonly string[] | undefined): boolean {
  if (!values || values.length === 0) return true;
  return values.every((value) => value.trim() === '');
}

/** Names the field only. A value or a custom header name can hold a recipient or a secret. */
function invalidHeader(field: string) {
  return EmailError.InvalidHeader(`Email header is not allowed: ${field}`);
}

function assertHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): void {
  if (!headers) return;
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (
      !FIELD_NAME.test(name) ||
      typeof value !== 'string' ||
      UNSAFE_VALUE.test(value) ||
      MODELED.has(lower) ||
      seen.has(lower)
    ) {
      throw invalidHeader('headers');
    }
    seen.add(lower);
  }
}

/** By field, every modeled value that ends up in a message header or an attachment's MIME headers. */
function modeledValues(
  message: EmailMessage,
): Record<string, readonly (string | undefined)[]> {
  const attachments = message.attachments ?? [];
  return {
    subject: [message.subject],
    'from.name': [message.from.name],
    'from.email': [message.from.email],
    replyTo: [message.replyTo],
    to: message.to,
    cc: message.cc ?? [],
    bcc: message.bcc ?? [],
    'attachments.filename': attachments.map(({ filename }) => filename),
    'attachments.contentType': attachments.map(
      ({ contentType }) => contentType,
    ),
  };
}

function assertModeledValues(message: EmailMessage): void {
  for (const [field, values] of Object.entries(modeledValues(message))) {
    if (
      values.some((value) => value !== undefined && UNSAFE_VALUE.test(value))
    ) {
      throw invalidHeader(field);
    }
  }
}

export function assertEmailMessage(message: EmailMessage): void {
  if (blanks(message.to)) throw EmailError.InvalidRecipient();
  assertModeledValues(message);
  const text = message.text?.trim() ?? '';
  const html = message.html?.trim() ?? '';
  if (text === '' && html === '') throw EmailError.InvalidMessage();
  assertHeaders(message.headers);
}
