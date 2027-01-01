import type { CheckKind, CheckState } from '@patch/wire';

/** Why a check did not let something through. */
export type CheckStop =
  | 'cancelled'
  | 'failed'
  | 'unknown-device'
  | 'nobody-left'
  | 'unreadable'
  | 'cannot-check'
  | 'no-lock'
  | 'no-policy'
  | 'locked'
  | 'invalidated'
  | 'expired'
  | 'ended'
  | 'offline'
  | 'update';

/** The server would not take the answer, and why. */
export interface CheckRefused {
  refused: string;
}

/** The words for a stop; `kind` is this device's check, a passkey being a browser's. */
export function stopWords(stop: CheckStop | CheckRefused, kind?: CheckKind): string {
  if (typeof stop === 'object') return stop.refused;
  switch (stop) {
    case 'cancelled':
      return 'Not approved: the check was cancelled';
    case 'failed':
      return 'Not approved: the check did not hold';
    case 'expired':
      return 'Not approved: the check took too long';
    case 'ended':
      return 'Not approved: this request is over';
    case 'unknown-device':
      return 'This device cannot approve yet';
    case 'nobody-left':
      return "No other device can allow this one. On the server's computer, run: patch-server device-check reset";
    case 'unreadable':
      return 'The check cannot be read on the server';
    case 'cannot-check':
      return `This ${kind === 'webauthn' ? 'browser' : 'device'} can't check it's you. Approve on another device.`;
    case 'no-lock':
      return 'Set a screen lock on this device to approve here';
    case 'no-policy':
      return 'Install Patch from its .deb package to approve here';
    case 'locked':
      return 'Unlock this device, then approve again';
    case 'invalidated':
      return "Android reset this phone's check. Revoke this phone in Linked devices on another device, then pair it again.";
    case 'offline':
      return 'You are offline. Allowing needs the server to check it, so allow again once you are back';
    case 'update':
      return 'Update Patch on this device, or approve on another one';
  }
}

export const JOIN_WORDS = {
  allowed: 'Allowed. Approve again.',
  denied: 'Not allowed to approve',
  expired: 'The request ran out',
} as const;

/** What the system's check shows for a call that has no card of its own. */
const ROUTE_WHAT: readonly [RegExp, string][] = [
  [/^\/api\/auth\/signin\/[^/]+\/approve$/, 'Approve a sign-in'],
  [/^\/api\/auth\/pair\/start$/, 'Pair a device'],
  [/^\/api\/devices$/, 'Make a device token'],
  [/^\/api\/settings(\/shared)?$/, 'Change what agents may do'],
  [/^\/api\/jobs\/[^/]+\/outside-access$/, 'Let this job use my settings'],
  [/^\/api\/check\/requests\/[^/]+\/allow$/, 'Allow a device to approve'],
];

export const JOIN_WHAT = 'Ask to approve on this device';
export const routeWhat = (path: string): string =>
  ROUTE_WHAT.find(([re]) => re.test(path.split('?')[0]!))?.[1] ?? 'Approve this change';

/** The devices that are signed in but that nobody answers a card on. */
const NEVER_APPROVES = new Set(['screen', 'voice-device', 'tv', 'terminal']);

/** How a linked device approves. Null while no check is asked for, before the first is set up, and for a device nobody approves on. */
export function approvesWith(
  d: { surfaceId: string; surfaceKind: string },
  check: CheckState | null,
): string | null {
  if (!check?.required || !check.setUp || NEVER_APPROVES.has(d.surfaceKind)) return null;
  switch (check.devices.find((x) => x.surfaceId === d.surfaceId)?.kind) {
    case 'p256':
      return `Approves with ${d.surfaceKind === 'desktop' ? 'Touch ID' : 'fingerprint'}`;
    case 'ed25519':
      return 'Approves with password';
    case 'webauthn':
      return 'Approves with passkey';
    case undefined:
      return "Can't approve";
  }
}
