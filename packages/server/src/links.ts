// The one kind of link that lets a request in without a credential
// (spec/01 § Links). A link names nothing itself: the route knows which
// resource it guards, and the link proves a scope on it until an expiry, for
// as long as the resource's revocation counter has not moved.

import { createHmac, timingSafeEqual } from 'node:crypto';

/** `save`: may read, and keep the resource's own state, but not act for the user. */
export type LinkScope = 'read' | 'save' | 'write';
const SCOPES: Record<string, LinkScope> = { r: 'read', s: 'save', w: 'write' };
export type LinkRefusal = 'invalid' | 'expired' | 'revoked';
export type LinkVerdict = { scope: LinkScope } | { refused: LinkRefusal };

export interface LinkGrant {
  /** What the link opens, e.g. `pad|<id>`. Never appears in the link. */
  resource: string;
  scope: LinkScope;
  expiresAt: number;
  /** The resource's revocation counter when the link was made. */
  rev: number;
}

export interface Links {
  mint(grant: LinkGrant): string;
  /** `rev` is the resource's counter now: a link made under another is revoked. */
  check(token: string, resource: string, rev: number, nowMs: number): LinkVerdict;
}

const TOKEN = /([rsw])\.([0-9a-z]{1,11})\.([0-9a-z]{1,11})\.([A-Za-z0-9_-]{43})/;
const TOKEN_RE = new RegExp(`^${TOKEN.source}$`);
const TOKENS = new RegExp(TOKEN.source, 'g');

/** A page as text, with no link in it that still opens anything. */
export const withoutLinks = (page: string): string => page.replace(TOKENS, '');

export function createLinks(secret: Buffer): Links {
  const mac = (g: LinkGrant): Buffer =>
    createHmac('sha256', secret)
      .update(JSON.stringify(['link', g.resource, g.scope, g.expiresAt, g.rev]))
      .digest();

  return {
    mint(grant) {
      if (!Number.isSafeInteger(grant.expiresAt) || !Number.isSafeInteger(grant.rev)) {
        throw new Error('a link needs a whole-number expiry and revocation counter');
      }
      return [
        grant.scope[0],
        grant.expiresAt.toString(36),
        grant.rev.toString(36),
        mac(grant).toString('base64url'),
      ].join('.');
    },
    check(token, resource, rev, nowMs) {
      const m = TOKEN_RE.exec(token);
      if (!m) return { refused: 'invalid' };
      const scope = SCOPES[m[1]!]!;
      const expiresAt = parseInt(m[2]!, 36);
      const madeUnder = parseInt(m[3]!, 36);
      const want = mac({ resource, scope, expiresAt, rev: madeUnder });
      const got = Buffer.from(m[4]!, 'base64url');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return { refused: 'invalid' };
      // One spelling per link: `007` and `7` parse alike.
      if (this.mint({ resource, scope, expiresAt, rev: madeUnder }) !== token)
        return { refused: 'invalid' };
      if (madeUnder !== rev) return { refused: 'revoked' };
      if (expiresAt <= nowMs) return { refused: 'expired' };
      return { scope };
    },
  };
}

/** What a person is told when a link no longer opens. */
export const LINK_REFUSAL_TEXT: Record<Exclude<LinkRefusal, 'invalid'>, string> = {
  expired: 'This link has expired.',
  revoked: 'This link was turned off.',
};
