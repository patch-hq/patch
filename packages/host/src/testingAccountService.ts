import type { AccountService } from './providerAdapters.js';

/** A credential that always resolves, for tests that do not exercise the gate. */
export const okCredential =
  (accessToken = 'fake-token'): AccountService['resolveCredential'] =>
  async () => ({ ok: true, accessToken });

/**
 * A full AccountService with neutral answers: no held accounts or labels,
 * nothing spent or limited, nowhere to rotate to, host not out of credit, and a
 * credential that resolves. A test overrides only what it exercises.
 */
export function fakeAccountService(overrides: Partial<AccountService> = {}): AccountService {
  return {
    heldAccounts: () => [],
    label: () => undefined,
    spent: () => ({ spent: false }),
    nextAfterExhausted: () => undefined,
    routing: () => undefined,
    resolveCredential: okCredential(),
    hostOutOfCredit: () => false,
    limitInfo: () => undefined,
    ...overrides,
  };
}
