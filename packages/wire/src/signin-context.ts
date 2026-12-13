// What a signed-in device is shown to judge "is this sign-in request genuine?".
// The asking device is not signed in, so its own label is only a claim; the
// time, address, place and network below are what the server saw.

import { z } from 'zod';

export const SignInPlace = z
  .object({
    city: z.string().nullable(),
    region: z.string().nullable(),
    country: z.string().nullable(),
    latitude: z.number(),
    longitude: z.number(),
    /** The network operator the address belongs to (an ISP, a company). */
    network: z.string().nullable(),
    timezone: z.string().nullable(),
  })
  .strict();
export type SignInPlace = z.infer<typeof SignInPlace>;

export const SignInContext = z
  .object({
    /** When the request reached the server (ms since epoch). */
    requestedAt: z.number(),
    /** The address the request came from, as the server saw it. */
    ip: z.string(),
    /** `surface-web`, `surface-mobile`, … as the asking device declared. */
    clientType: z.string(),
    /** The name of a device already signed in under the same identity, when there is one. */
    knownDevice: z.string().nullable(),
    /** Where the address is. Null when it could not be placed: `placeNote` says why. */
    place: SignInPlace.nullable(),
    placeNote: z.string().nullable(),
  })
  .strict();
export type SignInContext = z.infer<typeof SignInContext>;

/** "Bristol, England, United Kingdom" — whatever parts are known. */
export function signInPlaceName(place: SignInPlace): string {
  const parts: string[] = [];
  for (const p of [place.city, place.region, place.country]) {
    if (p !== null && p !== '' && !parts.includes(p)) parts.push(p);
  }
  return parts.join(', ');
}

export interface SignInFact {
  label: string;
  value: string;
}

/**
 * The plain-text rows every surface lists under the question. The place and
 * its map are shown separately, so the first row is the time.
 */
export function signInFacts(ctx: SignInContext, now: number): SignInFact[] {
  const ago = Math.max(0, Math.floor((now - ctx.requestedAt) / 60_000));
  const clock = new Date(ctx.requestedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const facts: SignInFact[] = [
    { label: 'Asked', value: `${clock} · ${ago === 0 ? 'just now' : `${ago} min ago`}` },
    { label: 'Address', value: ctx.ip },
  ];
  if (ctx.place?.network != null) facts.push({ label: 'Network', value: ctx.place.network });
  facts.push({
    label: 'Device',
    value:
      ctx.knownDevice === null ? 'New to this account' : `Signed in before as ${ctx.knownDevice}`,
  });
  return facts;
}
