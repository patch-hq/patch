// Pads on the phone (spec/14 § Pads): list grouping, badges and the Pad-card
// route. A Pad card is a `chat.artifact` whose url is the Pad's own route
// (`/pads/<id>`); it opens the Pad screen, never the artifact viewer.

import { count, type ArtifactTabRef, type PadView } from '@patch/wire';

/** An artifact the viewer can offer to share; other served pages have none. */
export type ArtifactKey = Extract<ArtifactTabRef, { kind: 'artifact' }>;

/** The shareable artifact a card's tab ref names, if it is one. */
export function artifactKey(ref: ArtifactTabRef | undefined): ArtifactKey | undefined {
  return ref?.kind === 'artifact' ? ref : undefined;
}

const PAD_URL = /^\/pads\/([^/?#]+)$/;

/** The Pad id a Pad card's url names, or null for an ordinary artifact. */
export function padIdFromArtifactUrl(url: string): string | null {
  const m = PAD_URL.exec(url);
  return m ? decodeURIComponent(m[1] as string) : null;
}

export function padRoute(padId: string): string {
  return `/pads/${encodeURIComponent(padId)}`;
}

/** Working while a sent batch awaits the agent, else the pending count, else nothing. */
export function padBadge(pad: Pick<PadView, 'working' | 'pending'>): string | null {
  if (pad.working) return 'Working';
  if (pad.pending > 0) return `${count(pad.pending, 'change')}`;
  return null;
}

/** Pads grouped by the app they design for (No app last), filtered by name, app or chat name. */
export function groupPads(
  pads: readonly PadView[],
  query: string,
  chatName: (chatId: string) => string,
): [string, PadView[]][] {
  const q = query.trim().toLowerCase();
  const out = new Map<string, PadView[]>();
  for (const p of pads) {
    const hay = `${p.name} ${p.app ?? ''} ${chatName(p.chatId)}`.toLowerCase();
    if (q && !hay.includes(q)) continue;
    const key = p.app ?? 'No app';
    out.set(key, [...(out.get(key) ?? []), p]);
  }
  return [...out].sort(([a], [b]) => (a === 'No app' ? 1 : b === 'No app' ? -1 : 0));
}

/**
 * Open a published artifact a Pad card opens
 * the Pad, anything else opens in the artifact viewer.
 */
export function openArtifactTarget(
  url: string,
  title: string,
  actions: {
    pushRoute: (route: string) => void;
    viewer: (absoluteUrl: string, title: string, key?: ArtifactKey) => void;
  },
  absolute: (path: string) => string,
  key?: ArtifactKey,
): void {
  const padId = padIdFromArtifactUrl(url);
  if (padId !== null) actions.pushRoute(padRoute(padId));
  else actions.viewer(absolute(url), title, key);
}

/**
 * Where a link in a Pad screen goes. The editor hands every link out of the frame as a
 * new-window request; on the phone that is the browser, never the Pad's own WebView.
 * Anything that is not a web address is refused by name, not dropped.
 */
export function padLinkTarget(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`a Pad link is not an address: ${url}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new Error(`Pad links to ${u.protocol} addresses cannot be opened`);
  return u.href;
}
