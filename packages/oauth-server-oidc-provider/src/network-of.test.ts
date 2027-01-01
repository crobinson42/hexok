import { expect, test } from 'vitest';
import { networkOf } from './network-of.js';

test('an IPv6 network counts as one client', () => {
  for (const [address, network] of [
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    [undefined, 'unknown'],
  ] as const)
    expect(networkOf(address)).toBe(network);
  expect(networkOf('2001:db8:1:2::9', 48)).toBe('2001:db8:1::/48');
  expect(networkOf('203.0.113.9', 48)).toBe('203.0.113.9');
});
