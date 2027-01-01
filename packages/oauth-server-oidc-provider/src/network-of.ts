import { isIPv6 } from 'node:net';

/**
 * What one client's requests are counted under. An IPv6 client usually has a
 * whole /64 to pick addresses from, so those count as one. A site can have a
 * /48, so a limit on what is kept counts that.
 */
export function networkOf(
  address: string | undefined,
  prefix: 48 | 64 = 64,
): string {
  if (address === undefined) return 'unknown';
  if (!isIPv6(address)) return address;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped !== undefined) return mapped;
  // The URL parser writes every IPv6 address in one way, without a zone.
  const plain = new URL(`http://[${address.split('%')[0]}]`).hostname;
  const [left = '', right] = plain.slice(1, -1).split('::');
  const groups = left === '' ? [] : left.split(':');
  if (right !== undefined) {
    const after = right === '' ? 0 : right.split(':').length;
    while (groups.length < 8 - after) groups.push('0');
    if (right !== '') groups.push(...right.split(':'));
  }
  return `${groups.slice(0, prefix / 16).join(':')}::/${prefix}`;
}
