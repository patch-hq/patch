// The display page inside the Patch TV app (spec/16 § TV). The app holds the
// TV's connection and this page is only its display, so the page's own frames
// (a closed tab, a stopped timer) and its token travel over the app's bridge.
// The app gives the bridge to the top document alone: a page an agent wrote
// runs in a sandboxed frame, where the bridge does not exist.

export interface TvBridge {
  /** One of the page's own frames, for the server. */
  send(frameJson: string): void;
  /** What a call to the server shows: the TV's token, and the proof of its key from an app that has one. */
  credential(): Promise<TvCredential>;
}

export interface TvCredential {
  token: string;
  proof?: string;
}

/** What the app injects into the top document; the only message it posts back is what was asked for. */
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
    /** Answers any message with a `TvCredential`. Absent in a TV app from before it had a key. */
    PatchTvCredential?: TvChannel;
    PatchTv?: LegacyTvInterface;
  }
}

type Host = Pick<Window, 'PatchTvChannel' | 'PatchTvCredential' | 'PatchTv'>;

/** Asks a channel for something, as often as wanted: the answers come in the order they were asked for. */
function asking(channel: TvChannel, message: string): () => Promise<string> {
  const waiting: Array<(answer: string) => void> = [];
  channel.onmessage = (event) => waiting.shift()?.(event.data);
  return () =>
    new Promise((resolve) => {
      waiting.push(resolve);
      channel.postMessage(message);
    });
}

/** The TV app's bridge, or undefined when the page is not inside the TV app. */
export function tvBridge(host: Host = window): TvBridge | undefined {
  const channel = host.PatchTvChannel;
  if (channel) {
    const signer = host.PatchTvCredential;
    const credential = signer && asking(signer, 'credential');
    const token = asking(channel, JSON.stringify({ kind: 'token' }));
    return {
      send: (frameJson) =>
        channel.postMessage(JSON.stringify({ kind: 'frame', frame: JSON.parse(frameJson) })),
      credential: async () =>
        credential ? (JSON.parse(await credential()) as TvCredential) : { token: await token() },
    };
  }
  // Accepted until the release after 22 Dec 2026, then removed (spec/16 § TV).
  const legacy = host.PatchTv;
  if (legacy) {
    return {
      send: (frameJson) => legacy.send(frameJson),
      credential: () => Promise.resolve({ token: legacy.token() }),
    };
  }
  return undefined;
}
