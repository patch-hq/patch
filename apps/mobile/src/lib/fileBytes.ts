import { File } from 'expo-file-system';

/** The whole file behind a `file://` URI. Throws when it cannot be read. */
export async function readFileBytes(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
