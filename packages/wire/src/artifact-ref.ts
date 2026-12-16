import type { ArtifactTabRef, ChatArtifactEvent } from './events.js';

const PAD_URL = /^\/pads\/([^/?#]+)$/;
const VIEW_URL = /^\/views\/([^/?#]+)$/;
const ARTIFACT_URL = /^\/api\/chats\/[^/]+\/artifact\/[^/?#]+(?:[?#].*)?$/;

type Card = Pick<ChatArtifactEvent, 'chatId' | 'artifactId' | 'url' | 'ref'>;

/**
 * The tab a `chat.artifact` card opens. Cards stamped before the event carried `ref` name their
 * page by `url` alone; this is the one place that reads that shape. A card that matches neither
 * is `undefined`, and the surface says so rather than guessing.
 */
export function artifactRefOf(card: Card): ArtifactTabRef | undefined {
  if (card.ref) return card.ref;
  const pad = PAD_URL.exec(card.url);
  if (pad) return { kind: 'pad', padId: decodeURIComponent(pad[1]!) };
  const view = VIEW_URL.exec(card.url);
  if (view) return { kind: 'view', chatId: card.chatId, viewId: decodeURIComponent(view[1]!) };
  if (ARTIFACT_URL.test(card.url)) {
    return { kind: 'artifact', chatId: card.chatId, artifactId: card.artifactId };
  }
  return undefined;
}
