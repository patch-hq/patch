// The phone's recordings on its own storage (spec/07 § Nothing said is lost): one file of PCM and one of
// its facts for each, in the app's document directory, which neither a kill nor an update clears.

import * as FileSystem from 'expo-file-system/legacy';
import type { RecordingMeta, RecordingStore } from '@patch/client';
import { base64ToBytes } from './base64';
import { encodeBase64 } from './pcmWav';
import type { DictationTarget } from './dictationSession';

const dir = (): string => `${FileSystem.documentDirectory}recordings/`;
const pcmUri = (id: string): string => `${dir()}${id}.pcm`;
const metaUri = (id: string): string => `${dir()}${id}.json`;
const base64 = { encoding: FileSystem.EncodingType.Base64 };

async function readMeta(id: string): Promise<RecordingMeta<DictationTarget>> {
  return JSON.parse(
    await FileSystem.readAsStringAsync(metaUri(id)),
  ) as RecordingMeta<DictationTarget>;
}

export const recordingStore: RecordingStore<DictationTarget> = {
  async create(meta) {
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    await FileSystem.writeAsStringAsync(pcmUri(meta.id), '', base64);
    await FileSystem.writeAsStringAsync(metaUri(meta.id), JSON.stringify(meta));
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
    await FileSystem.writeAsStringAsync(
      metaUri(id),
      JSON.stringify({ ...(await readMeta(id)), ...change }),
    );
  },
  async list(accountId) {
    await FileSystem.makeDirectoryAsync(dir(), { intermediates: true });
    const names = await FileSystem.readDirectoryAsync(dir());
    const metas = await Promise.all(
      names.filter((n) => n.endsWith('.json')).map((n) => readMeta(n.slice(0, -'.json'.length))),
    );
    return metas.filter((m) => m.accountId === accountId);
  },
  async remove(id) {
    await FileSystem.deleteAsync(pcmUri(id), { idempotent: true });
    await FileSystem.deleteAsync(metaUri(id), { idempotent: true });
  },
};
