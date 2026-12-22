// The display page inside the Patch TV app (spec/16 § TV). The app holds the
// TV's connection and this page is only its display, so the page's own frames
// (a closed tab, a stopped timer) and its token travel over the app's bridge.
// The app gives the bridge to the top document alone: a page an agent wrote
// runs in a sandboxed frame, where the bridge does not exist.

export interface TvBridge {
  /** One of the page's own frames, for the server. */
  send(frameJson: string): void;
  /** The TV's device token. */
  token(): Promise<string>;
}

/** What the app injects into the top document; the only message it posts back is the token. */
interface TvChannel {
  postMessage(message: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

/** The interface of a TV app released before the channel. */
interface LegacyTvInterface {
  send(frameJson: string): void;
  token(): string;
}

declare global {
  interface Window {
    PatchTvChannel?: TvChannel;
    PatchTv?: LegacyTvInterface;
  }
}

type Host = Pick<Window, 'PatchTvChannel' | 'PatchTv'>;

/** The TV app's bridge, or undefined when the page is not inside the TV app. */
export function tvBridge(host: Host = window): TvBridge | undefined {
  const channel = host.PatchTvChannel;
  if (channel) {
    return {
      send: (frameJson) =>
        channel.postMessage(JSON.stringify({ kind: 'frame', frame: JSON.parse(frameJson) })),
      token: () =>
        new Promise((resolve) => {
          channel.onmessage = (event) => resolve(event.data);
          channel.postMessage(JSON.stringify({ kind: 'token' }));
        }),
    };
  }
  // Accepted until the release after 22 Dec 2026, then removed (spec/16 § TV).
  const legacy = host.PatchTv;
  if (legacy) {
    return {
      send: (frameJson) => legacy.send(frameJson),
      token: () => Promise.resolve(legacy.token()),
    };
  }
  return undefined;
}
