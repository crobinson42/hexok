import { expect, it } from 'vitest';
import { appName } from './app-name.js';

it('makes a name safe to show', () => {
  for (const [raw, shown] of [
    ['Claude', 'Claude'],
    ['  Claude\n\tCode ', 'Claude Code'],
    ['Claude\u202E\u200B', 'Claude'],
    [undefined, 'An app with no name'],
    ['\u0000 ', 'An app with no name'],
    ['\u3164\u2800\uFE0F', 'An app with no name'],
    ['\u0301', 'An app with no name'],
    ['日本', '日本'],
    ['x'.repeat(30), 'x'.repeat(30)],
    ['x'.repeat(31), `${'x'.repeat(29)}…`],
    [`x${'🙂'.repeat(30)}`, `x${'🙂'.repeat(28)}…`],
  ] as const) {
    expect(appName(raw)).toBe(shown);
  }
});
