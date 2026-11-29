import { describe, expect, it } from 'vitest';
import { redactArguments } from './redact-arguments.js';

describe('redactArguments', () => {
  it('replaces each argument without changing the array ioredis owns', () => {
    const args = ['key', Buffer.from('SECRET-4821')];
    const error = Object.assign(new Error('WRONGTYPE'), {
      code: 'E',
      command: { name: 'set', args },
    });
    expect(redactArguments(error)).toBe(error);
    expect(error).toMatchObject({
      message: 'WRONGTYPE',
      code: 'E',
      command: { name: 'set', args: ['[REDACTED]', '[REDACTED]'] },
    });
    expect(args).toEqual(['key', Buffer.from('SECRET-4821')]);
  });

  it.each([
    "ERR unknown command 'xadd', with args beginning with: 'SECRET $& 4821' ",
    'ERR unknown command `xadd`, with args beginning with: `SECRET\n4821`, ',
  ])(
    'cuts quoted arguments from the message and keeps the stack frames: %j',
    (message) => {
      const error = Object.assign(new Error(message), {
        command: { name: 'xadd', args: ['SECRET'] },
      });
      const frames = error.stack?.slice(error.stack.indexOf('\n    at '));
      redactArguments(error);
      expect(error.message).toMatch(/^ERR unknown command .xadd.$/);
      expect(error.stack).toBe(`Error: ${error.message}${frames}`);
    },
  );

  it('leaves an error without an ioredis command alone', () => {
    const message = 'cut, with args beginning with: here';
    const error = Object.assign(new Error(message), { command: 'npm test' });
    expect(redactArguments(error)).toBe(error);
    expect(error).toMatchObject({ message, command: 'npm test' });
    expect(redactArguments('a string')).toBe('a string');
    expect(redactArguments(undefined)).toBeUndefined();
  });
});
