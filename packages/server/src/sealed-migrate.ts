// Moving a secret from a plain file into the sealed store, in two steps an
// interruption can land between: seal it (the plain copy stays, so the build
// before this one still starts on the folder), and later remove the plain copy.
// Both steps do nothing when already done. A plain copy that differs from the
// sealed one is never resolved by choosing one.

import { SealedStoreError, type SealedStore } from './sealed-store.js';

/** One secret's plain copy. `read` answers undefined when there is none. */
export interface PlainSecret {
  name: string;
  /** Where the plain copy is, for the person. */
  where: string;
  read(): string | undefined;
  /** Write the plain copy of a value made or changed by this build; absent where another writer keeps it. */
  write?(value: string): void;
  remove(): void;
}

function agreeing(store: SealedStore, secret: PlainSecret, plain: string): boolean {
  const sealed = store.get(secret.name);
  if (sealed !== undefined && sealed !== plain) {
    throw new SealedStoreError(
      `"${secret.name}" in ${secret.where} is not the one Patch sealed. Patch will not choose between them: ` +
        `remove the copy in ${secret.where} to keep the sealed one.`,
    );
  }
  return sealed === plain;
}

/** Seal every plain copy the store does not hold yet. */
export function sealPlainSecrets(store: SealedStore, secrets: readonly PlainSecret[]): void {
  for (const secret of secrets) {
    const plain = secret.read();
    if (plain === undefined) continue;
    if (!agreeing(store, secret, plain)) store.set(secret.name, plain);
  }
}

/** Remove every plain copy; each must already be sealed. */
export function removePlainSecrets(store: SealedStore, secrets: readonly PlainSecret[]): void {
  for (const secret of secrets) {
    const plain = secret.read();
    if (plain === undefined) continue;
    if (!agreeing(store, secret, plain)) {
      throw new SealedStoreError(
        `"${secret.name}" in ${secret.where} is not sealed yet, so it stays`,
      );
    }
    secret.remove();
  }
}
