export const cacheDirectory: string = 'file:///cache/';
export const documentDirectory: string = 'file:///documents/';

export enum EncodingType {
  UTF8 = 'utf8',
  Base64 = 'base64',
}

const files = new Map<string, string>();
const present = new Set<string>();
let tear = false;

export async function writeAsStringAsync(
  fileUri: string,
  contents: string,
  options?: { encoding?: EncodingType | 'utf8' | 'base64'; append?: boolean },
): Promise<void> {
  if (options?.append && options.encoding === EncodingType.Base64) {
    const before = Buffer.from(files.get(fileUri) ?? '', 'base64');
    files.set(fileUri, Buffer.concat([before, Buffer.from(contents, 'base64')]).toString('base64'));
    return;
  }
  if (tear) {
    tear = false;
    files.set(fileUri, contents.slice(0, Math.floor(contents.length / 2)));
    throw new Error('killed mid-write');
  }
  files.set(fileUri, contents);
}

export async function makeDirectoryAsync(_uri: string, _options?: object): Promise<void> {}

export async function readDirectoryAsync(dirUri: string): Promise<string[]> {
  return [...files.keys()].filter((k) => k.startsWith(dirUri)).map((k) => k.slice(dirUri.length));
}

export async function readAsStringAsync(fileUri: string): Promise<string> {
  return files.get(fileUri) ?? '';
}

export async function deleteAsync(fileUri: string, _options?: object): Promise<void> {
  files.delete(fileUri);
  // A directory goes with what is in it.
  if (fileUri.endsWith('/'))
    for (const name of [...files.keys()]) if (name.startsWith(fileUri)) files.delete(name);
}

let free = 10 * 1024 ** 3;
export const __setFreeBytes = (n: number): void => {
  free = n;
};
export async function getFreeDiskStorageAsync(): Promise<number> {
  return free;
}

export const __fileNames = (): string[] => [...files.keys()];

// The APK installer (src/lib/apkInstall.ts): a download that reports progress,
// and the content:// URI the installer reads it through.
export interface DownloadProgressData {
  totalBytesWritten: number;
  totalBytesExpectedToWrite: number;
}
export let __downloads: Array<{ url: string; fileUri: string }> = [];
export let __downloadStatus = 200;
export let __downloadError: Error | null = null;
export function __setDownload(opts: { status?: number; error?: Error | null }): void {
  __downloadStatus = opts.status ?? 200;
  __downloadError = opts.error ?? null;
}
export function __resetDownloads(): void {
  present.clear();
  __downloads = [];
  __downloadStatus = 200;
  __downloadError = null;
}
export function createDownloadResumable(
  url: string,
  fileUri: string,
  _options: object,
  onProgress?: (p: DownloadProgressData) => void,
): { downloadAsync(): Promise<{ uri: string; status: number } | undefined> } {
  return {
    async downloadAsync() {
      __downloads.push({ url, fileUri });
      if (__downloadError) throw __downloadError;
      onProgress?.({ totalBytesWritten: 50, totalBytesExpectedToWrite: 100 });
      onProgress?.({ totalBytesWritten: 100, totalBytesExpectedToWrite: 100 });
      if (__downloadStatus === 200) present.add(fileUri);
      return { uri: fileUri, status: __downloadStatus };
    },
  };
}
export async function getContentUriAsync(fileUri: string): Promise<string> {
  return fileUri.replace('file:///cache/', 'content://patch.files/cache/');
}

// Staged APKs: a finished download is a file; moveAsync promotes the .part.
export async function getInfoAsync(fileUri: string): Promise<{ exists: boolean }> {
  return { exists: present.has(fileUri) };
}
export async function moveAsync(opts: { from: string; to: string }): Promise<void> {
  present.delete(opts.from);
  present.add(opts.to);
  const text = files.get(opts.from);
  if (text !== undefined) {
    files.set(opts.to, text);
    files.delete(opts.from);
  }
}

/** A write that dies half way: what lands on disk is cut short. */
export function __tearNextWrite(): void {
  tear = true;
}
export function __setFile(uri: string, contents: string): void {
  files.set(uri, contents);
}

// The current expo-file-system API (src/lib/fileBytes.ts).
const bytesByUri = new Map<string, Uint8Array>();
export function __setFileBytes(uri: string, bytes: Uint8Array): void {
  bytesByUri.set(uri, bytes);
}
export class File {
  constructor(private readonly uri: string) {}
  async bytes(): Promise<Uint8Array> {
    const bytes = bytesByUri.get(this.uri);
    if (!bytes) throw new Error(`no such file: ${this.uri}`);
    return bytes;
  }
}
