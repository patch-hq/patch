// The phone's recordings on its own storage (spec/07 § Nothing said is lost): one file of PCM and one of
// its facts for each, in the app's document directory, which neither a kill nor an update clears.

import * as FileSystem from 'expo-file-system/legacy';
import type { RecordingMeta, RecordingStore } from '@patch/client';
import { base64ToBytes } from './base64';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../stores/uiStore';
import { encodeBase64 } from './pcmWav';
import type { DictationTarget } from './dictationSession';

const dir = (): string => `${FileSystem.documentDirectory}recordings/`;
const pcmUri = (id: string): string => `${dir()}${id}.pcm`;
const metaUri = (id: string): string => `${dir()}${id}.json`;
const base64 = { encoding: FileSystem.EncodingType.Base64 };

/** A change to the facts is written beside them and moved over, so a kill mid-write leaves the old facts whole. */
async function writeMeta(meta: RecordingMeta<DictationTarget>): Promise<void> {
  const tmp = `${metaUri(meta.id)}.tmp`;
  await FileSystem.writeAsStringAsync(tmp, JSON.stringify(meta));
  await FileSystem.moveAsync({ from: tmp, to: metaUri(meta.id) });
}

// A recording whose facts cannot be read is said once per launch; its audio is left where it is.
const said = new Set<string>();

async function readMeta(id: string): Promise<RecordingMeta<DictationTarget>> {
  return JSON.parse(
    await FileSystem.readAsStringAsync(metaUri(id)),
  ) as RecordingMeta<DictationTarget>;
}

export const recordingStore: RecordingStore<DictationTarget> & {
  clear(): Promise<void>;
  all(): Promise<RecordingMeta<DictationTarget>[]>;
} = {
  /** Every recording on the phone, whoever's: the account is being left. */
  async clear() {
    await FileSystem.deleteAsync(dir(), { idempotent: true });
  },
  async create(meta) {
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    await FileSystem.writeAsStringAsync(pcmUri(meta.id), '', base64);
    await writeMeta(meta);
  },
  async append(id, pcm) {
    await FileSystem.writeAsStringAsync(
      pcmUri(id),
      encodeBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
      {
        ...base64,
        append: true,
      },
    );
  },
  async read(id) {
    const bytes = base64ToBytes(await FileSystem.readAsStringAsync(pcmUri(id), base64));
    return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  },
  async patch(id, change) {
    await writeMeta({ ...(await readMeta(id)), ...change });
  },
  async list(accountId) {
    return (await this.all()).filter((m) => m.accountId === accountId);
  },
  /** Every recording on the phone, whoever's. */
  async all() {
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    const names = await FileSystem.readDirectoryAsync(dir());
    const metas = await Promise.all(
      names
        .filter((n) => n.endsWith('.json'))
        .map(async (n) => {
          const id = n.slice(0, -'.json'.length);
          try {
            return await readMeta(id);
          } catch (e) {
            if (!said.has(id)) {
              said.add(id);
              useUiStore.getState().pushError(errorCopy.title('recordingFailed'), {
                detail: `A recording's details cannot be read; its audio is kept: ${(e as Error).message}`,
              });
            }
            return null;
          }
        }),
    );
    return metas.filter((m): m is RecordingMeta<DictationTarget> => m !== null);
  },
  async remove(id) {
    await FileSystem.deleteAsync(pcmUri(id), { idempotent: true });
    await FileSystem.deleteAsync(metaUri(id), { idempotent: true });
    await FileSystem.deleteAsync(`${metaUri(id)}.tmp`, { idempotent: true });
  },
};
