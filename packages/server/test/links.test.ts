import { describe, expect, it } from 'vitest';
import { createLinks, type LinkGrant } from '../src/links.js';

const links = createLinks(Buffer.alloc(32, 7));
const NOW = 1_800_000_000_000;
const grant: LinkGrant = { resource: 'pad|p1', scope: 'read', expiresAt: NOW + 1000, rev: 3 };

describe('links', () => {
  it('opens its own resource with its own scope until it expires', () => {
    const token = links.mint(grant);
    expect(links.check(token, 'pad|p1', 3, NOW)).toEqual({ scope: 'read' });
    expect(links.check(links.mint({ ...grant, scope: 'write' }), 'pad|p1', 3, NOW)).toEqual({
      scope: 'write',
    });
    expect(links.check(token, 'pad|p1', 3, NOW + 1000)).toEqual({ refused: 'expired' });
  });

  it('is revoked once the resource counter moves, even if it has also expired', () => {
    const token = links.mint(grant);
    expect(links.check(token, 'pad|p1', 4, NOW)).toEqual({ refused: 'revoked' });
    expect(links.check(token, 'pad|p1', 4, NOW + 5000)).toEqual({ refused: 'revoked' });
  });

  it('does not open another resource, or one whose name runs into the next field', () => {
    const token = links.mint(grant);
    expect(links.check(token, 'pad|p2', 3, NOW)).toEqual({ refused: 'invalid' });
    expect(links.check(token, 'artifact|p1', 3, NOW)).toEqual({ refused: 'invalid' });
    const joined = links.mint({ ...grant, resource: 'pad|p1","read' });
    expect(links.check(joined, 'pad|p1', 3, NOW)).toEqual({ refused: 'invalid' });
  });

  it('refuses a link whose scope, expiry or counter was edited', () => {
    const [scope, exp, rev, mac] = links.mint(grant).split('.') as [string, string, string, string];
    const later = (NOW + 9_000_000).toString(36);
    for (const forged of [
      ['w', exp, rev, mac],
      [scope, later, rev, mac],
      [scope, exp, '4', mac],
      [scope, exp, rev, mac.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))],
    ]) {
      expect(links.check(forged.join('.'), 'pad|p1', 4, NOW)).toEqual({ refused: 'invalid' });
    }
  });

  it('accepts one spelling of a link only', () => {
    const [scope, exp, rev, mac] = links.mint(grant).split('.') as [string, string, string, string];
    const padded = [scope, `0${exp}`, rev, mac].join('.');
    expect(links.check(padded, 'pad|p1', 3, NOW)).toEqual({ refused: 'invalid' });
  });

  it('refuses anything that is not a link, and a link from another secret', () => {
    for (const junk of [
      '',
      'r.1.1',
      'é'.repeat(64),
      `r.zz.0.${'é'.repeat(43)}`,
      'x.1.1.' + 'A'.repeat(43),
    ]) {
      expect(links.check(junk, 'pad|p1', 3, NOW)).toEqual({ refused: 'invalid' });
    }
    const other = createLinks(Buffer.alloc(32, 8)).mint(grant);
    expect(links.check(other, 'pad|p1', 3, NOW)).toEqual({ refused: 'invalid' });
  });

  it('will not mint a link without a whole-number expiry', () => {
    expect(() => links.mint({ ...grant, expiresAt: Number.NaN })).toThrow();
  });
});
