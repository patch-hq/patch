import { describe, expect, it } from 'vitest';
import { clientIp } from '../src/client-ip.js';

const req = (peer: string, headers: Record<string, string> = {}) =>
  ({ socket: { remoteAddress: peer }, headers }) as Parameters<typeof clientIp>[0];

describe('clientIp', () => {
  it('uses Cf-Connecting-Ip when the peer is loopback', () => {
    expect(clientIp(req('::1', { 'cf-connecting-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req('::ffff:127.0.0.1', { 'cf-connecting-ip': '203.0.113.7' }))).toBe(
      '203.0.113.7',
    );
  });
  it('ignores spoofed headers from a non-loopback peer', () => {
    const r = req('198.51.100.9', {
      'cf-connecting-ip': '203.0.113.7',
      'x-forwarded-for': '203.0.113.8',
    });
    expect(clientIp(r)).toBe('198.51.100.9');
  });
  it('never reads X-Forwarded-For, even from loopback', () => {
    expect(clientIp(req('::1', { 'x-forwarded-for': '203.0.113.8' }))).toBe('::1');
  });
  it('falls back to the socket address with no or invalid header', () => {
    expect(clientIp(req('198.51.100.9'))).toBe('198.51.100.9');
    expect(clientIp(req('::1', { 'cf-connecting-ip': 'not-an-ip' }))).toBe('::1');
  });
});
