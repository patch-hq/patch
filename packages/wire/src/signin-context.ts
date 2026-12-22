// What a signed-in device is shown to judge "is this sign-in request genuine?".
// The asking device is not signed in, so its own label is only a claim; where
// the request came from is judged by the server against the addresses of the
// account's own devices. Country only, never a town: the six-digit code is the
// real check and this is a hint.

import { z } from 'zod';

const base = { requestedAt: z.number() };

export const SignInContext = z.discriminatedUnion('relation', [
  z.object({ ...base, relation: z.literal('same-network') }).strict(),
  z.object({ ...base, relation: z.literal('same-country'), country: z.string() }).strict(),
  z.object({ ...base, relation: z.literal('unfamiliar-country'), country: z.string() }).strict(),
  z.object({ ...base, relation: z.literal('unknown'), note: z.string() }).strict(),
]);
export type SignInContext = z.infer<typeof SignInContext>;

/** The part of a context the server works out from the address; the request time is stamped on after. */
export type SignInJudgement = SignInContext extends infer C
  ? C extends unknown
    ? Omit<C, 'requestedAt'>
    : never
  : never;

const DEVICES: Record<string, string> = {
  Mac: 'a Mac',
  Windows: 'a Windows PC',
  Linux: 'a Linux PC',
  Android: 'an Android device',
  iOS: 'an iOS device',
};

/** "Chrome on a Mac" from the client's "<browser> on <os>" label. */
export function signInDeviceName(label: string): string {
  const at = label.lastIndexOf(' on ');
  if (at === -1) return label;
  const os = label.slice(at + 4);
  return `${label.slice(0, at)} on ${DEVICES[os] ?? os}`;
}

export interface SignInPrompt {
  /** The whole prompt: a short title, nothing under it but Deny and Allow. */
  title: string;
  /** Someone from a country none of the account's devices are in: Deny leads. */
  warning: boolean;
}

/**
 * The title every surface shows for a waiting request, and in its push.
 * `context` is undefined until it has loaded; only a country none of the
 * account's devices are in changes it.
 */
export function signInPrompt(label: string, context: SignInContext | undefined): SignInPrompt {
  if (context?.relation === 'unfamiliar-country') {
    return { title: `Sign-in from ${context.country}`, warning: true };
  }
  return { title: `${label} wants to sign in`, warning: false };
}
