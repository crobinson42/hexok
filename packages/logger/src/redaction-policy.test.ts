import { describe, expect, it } from 'vitest';
import { MemoryLogger, type Redact, RedactingLogger } from './index.js';

/**
 * The policy StaffDuty and DutyHire carry in `redaction.ts`, written against
 * the public API: an error that quotes values becomes the same error with
 * `message withheld`, a safe `code`, and a constant `codeName`.
 */
const QUOTING_NAME = /^(Mongo|BSON)|^ReplyError$/;

function quotes(error: Error): boolean {
  if (Reflect.has(error, 'keyValue') || Reflect.has(error, 'errorResponse')) {
    return true;
  }
  if (QUOTING_NAME.test(error.name)) return true;
  const command: unknown = Reflect.get(error, 'command');
  return typeof command === 'object' && command !== null;
}

function codeName(error: Error): string | undefined {
  const value: unknown = Reflect.get(error, 'codeName');
  return typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value)
    ? value
    : undefined;
}

const policy: Redact = {
  error(error) {
    if (!quotes(error)) return undefined;
    const name = codeName(error);
    if (name === undefined) return 'message withheld';
    // A replacement keeps the constant `codeName`, which a copy would drop.
    return Object.assign(new Error('message withheld'), {
      name: error.name,
      stack: error.stack?.replace(error.message, 'message withheld'),
      codeName: name,
    });
  },
};

const EMAIL = 'ana@example.com';

function duplicateKey(): Error {
  return Object.assign(new Error(`dup key: { email: "${EMAIL}" }`), {
    name: 'MongoServerError',
    code: 11000,
    codeName: 'DuplicateKey',
    keyValue: { email: EMAIL },
    errmsg: `dup key ${EMAIL}`,
  });
}

describe('an application redaction policy on the public API', () => {
  it('withholds a driver error, keeping its name, code, and codeName', () => {
    const sink = new MemoryLogger();
    const logger = new RedactingLogger({ sink, redact: policy });
    logger.warn('write failed', {
      error: duplicateKey(),
      nested: [{ error: duplicateKey() }],
    });
    expect(JSON.stringify(sink.records)).not.toContain(EMAIL);
    expect(sink.records[0]?.fields.error).toMatchObject({
      name: 'MongoServerError',
      message: 'message withheld',
    });
  });

  it('keeps the replacement as an Error with its codeName, for a sink that reads the object', () => {
    const received: Error[] = [];
    const sink = new MemoryLogger();
    const logger = new RedactingLogger({
      sink: Object.assign(Object.create(sink), {
        error: (error: Error) => received.push(error),
      }),
      redact: policy,
    });
    logger.error(duplicateKey());
    expect(received[0]).toBeInstanceOf(Error);
    expect(received[0]).toMatchObject({
      name: 'MongoServerError',
      message: 'message withheld',
      codeName: 'DuplicateKey',
    });
    expect(received[0]?.stack).not.toContain(EMAIL);
  });

  it('redacts a driver error below an ordinary one and in an AggregateError', () => {
    const sink = new MemoryLogger();
    const logger = new RedactingLogger({ sink, redact: policy });
    const wrapped = new Error('could not save', { cause: duplicateKey() });
    const many = new AggregateError([duplicateKey(), new Error('ok')], 'many');
    logger.error(wrapped, { many });
    expect(JSON.stringify(sink.records)).not.toContain(EMAIL);
    expect(sink.records[0]?.error).toMatchObject({
      message: 'could not save',
      cause: { message: 'message withheld' },
    });
  });

  it('logs an error that quotes nothing as it is', () => {
    const sink = new MemoryLogger();
    const logger = new RedactingLogger({ sink, redact: policy });
    const fine = new Error('plain');
    logger.warn('x', { fine });
    expect(sink.records[0]?.fields.fine).toMatchObject({ message: 'plain' });
  });
});
