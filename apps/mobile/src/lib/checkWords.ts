import type { CheckState } from '@patch/wire';

/** How a linked device approves, in the Linked devices list. Nothing before the first device has set up the check. */
export function approvesWith(
  d: { surfaceId: string; surfaceKind: string },
  check: CheckState | null,
): string | null {
  if (!check?.setUp) return null;
  const row = check.devices.find((x) => x.surfaceId === d.surfaceId);
  if (!row) return "Can't approve";
  switch (row.kind) {
    case 'p256':
      return `Approves with ${d.surfaceKind === 'desktop' ? 'Touch ID' : 'fingerprint'}`;
    case 'ed25519':
      return 'Approves with password';
    case 'webauthn':
      return 'Approves with passkey';
  }
}
