// How far each file of an unsent message has gone. Held in memory only: after a restart the upload begins again,
// and a stale fraction would be a wrong one.

import { createAccountStore } from '../stores/accountStore.js';

export interface ProgressState {
  /** 0 to 1, by `localId` and file key. */
  fractions: Record<string, number>;
}

export const useUploadProgress = createAccountStore<ProgressState>(() => ({ fractions: {} }));

const at = (localId: string, fileKey: string): string => `${localId}\0${fileKey}`;

export const uploadProgress = {
  set(localId: string, fileKey: string, fraction: number): void {
    useUploadProgress.setState((s) => ({
      fractions: { ...s.fractions, [at(localId, fileKey)]: fraction },
    }));
  },
  clear(localId: string, fileKey: string): void {
    useUploadProgress.setState((s) => {
      const { [at(localId, fileKey)]: _gone, ...rest } = s.fractions;
      return { fractions: rest };
    });
  },
};

/** The sum of the fractions of `fileKeys` of this message that are on their way. */
export function inFlightOf(
  { fractions }: ProgressState,
  localId: string,
  fileKeys: readonly string[],
): number {
  return fileKeys.reduce((sum, k) => sum + (fractions[at(localId, k)] ?? 0), 0);
}
