import type { Ref } from '../model/types.js';

const PAD_PATH = /^\/pads\/([^/?#]+)$/;
const ARTIFACT_PATH = /^\/api\/chats\/([^/]+)\/artifact\/([^/?#]+)$/;

/** What a `chat.artifact` URL opens: a Pad card names the Pad's own page. */
export function artifactRef(url: string, chatId: string): Ref {
  const pad = PAD_PATH.exec(url);
  if (pad) return { kind: 'pad', padId: decodeURIComponent(pad[1]!) };
  const match = ARTIFACT_PATH.exec(new URL(url, window.location.origin).pathname);
  if (!match) throw new Error(`Not an artifact URL: ${url}`);
  return { kind: 'artifact', chatId, artifactId: decodeURIComponent(match[2]!) };
}
