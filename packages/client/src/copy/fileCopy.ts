import { requestResponse } from '../rest/request.js';
import { deviceCopy, type DeviceCopy } from './deviceCopy.js';

/** A served file as the device holds it: text as it is, anything else as base64. */
export interface CopiedFile {
  contentType: string;
  text?: string;
  base64?: string;
}

const isText = (contentType: string): boolean =>
  /^text\/|json|xml|javascript|svg/i.test(contentType);

function base64Of(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function loadFile(path: string, signal: AbortSignal): Promise<CopiedFile> {
  const res = await requestResponse(path, { signal });
  const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
  return isText(contentType)
    ? { contentType, text: await res.text() }
    : { contentType, base64: base64Of(new Uint8Array(await res.arrayBuffer())) };
}

/** The copy of the file the server serves at `path`, such as a Pad screen's page and its assets. */
export const fileCopy = (path: string): DeviceCopy<CopiedFile> =>
  deviceCopy(`file:${path}`, (signal) => loadFile(path, signal));
