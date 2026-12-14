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
  title: string;
  detail: string;
  /** Someone from a country none of the account's devices are in: Deny leads. */
  warning: boolean;
}

function ago(requestedAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - requestedAt) / 60_000));
  return minutes === 0 ? 'just now' : `${minutes} min ago`;
}

/** The words every surface shows for a waiting request; `context` is undefined until it has loaded. */
export function signInPrompt(
  label: string,
  context: SignInContext | undefined,
  now: number,
): SignInPrompt {
  const title = `Sign in on ${signInDeviceName(label)}?`;
  if (context === undefined) {
    return { title, detail: 'Loading where this came from…', warning: false };
  }
  switch (context.relation) {
    case 'same-network':
      return {
        title,
        detail: `On your home network · ${ago(context.requestedAt, now)}`,
        warning: false,
      };
    case 'same-country':
      return {
        title,
        detail: `Different network · ${context.country} · ${ago(context.requestedAt, now)}`,
        warning: false,
      };
    case 'unfamiliar-country':
      return {
        title: `Someone is trying to sign in from ${context.country}`,
        detail: "None of your devices are there. If this isn't you, deny it.",
        warning: true,
      };
    case 'unknown':
      return { title, detail: context.note, warning: false };
  }
}
