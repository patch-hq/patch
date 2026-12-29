// Deciding, at launch, what the window will show (spec/05 § Desktop first run).
// With a connection remembered, the window goes straight to it — bringing up
// whatever it needs on this Mac first (the local server, or the bridge a
// relayed server is reached through). With none, the first run asks, and keeps
// asking until an answer works: the question is never answered by guessing.

import { RelayConnection, type WebSocketCtor } from '@patch/relay';
import { startBridge, type Bridge } from '@patch/relay/bridge';
import { addBridgeKeyToFetch, newBridgeKey, publishBridgeKey } from '@patch/wire/bridge-key';
import WebSocket from 'ws';
import { originOf, type SavedConnection, type SavedFile } from './connection.js';
import { describeFailure } from './failure.js';
import { joinServer, joinWithCode, type Joined } from './join.js';
import type { LocalServer } from './local-server.js';

/** What the first-run page lets the user choose between. */
export type Choice =
  | { kind: 'local'; name: string }
  | {
      /** A six-character code typed from another device's Link a device (spec/10 § Surface linking). */
      kind: 'code';
      code: string;
      /** Joining always sets this computer up as a host too. */
      host: { name: string };
    }
  | {
      kind: 'remote';
      input: string;
      /** Also install a host on this computer, under this name, so agents run here too. */
      host?: { name: string };
    };

/** The first-run page, as the launch sees it. */
export interface SetupUi {
  /** Show the choice; resolves with what the user picked. */
  choose(): Promise<Choice>;
  /** A setup step has started (`server`, `account`, `host`, `connect`, `pair`); the page words it. */
  progress(step: string): void;
  /** Say why that did not work, in words, with what was reported behind `detail`; `choose` is called again. */
  fail(message: string, detail?: string): void;
}

export interface Launch {
  /** Where the window reaches the server. */
  origin: string;
  /** Its lasting address; not `origin` for a server on this computer, which the window reaches by the app's own door. */
  address: string;
  /** The app's credential on that server; null once signed out of it. */
  credential: string | null;
  /** Where Patch runs: this computer, or a server of the user's own. */
  mode: 'local' | 'remote' | 'relay';
  /** This launch answered the first-run question; the welcome steps follow. */
  firstRun: boolean;
  /** This launch installed a host on this computer (joining with a host). */
  installedHost?: true;
  /** Everything started for it, stopped. */
  stop(): Promise<void>;
}

export interface LaunchOptions {
  /** The remembered connection. */
  file: SavedFile;
  /** This user's `~/.patch`, where a relay bridge's key is published. */
  patchHome: string;
  ui: SetupUi;
  /** What the server calls this app in its list of devices. */
  label: string;
  /** This computer's fixed identity (`machine-id.ts`). */
  deviceId: string;
  /** The relay a typed code is looked up at. */
  relayUrl: string;
  /** Bring up the local server and host; `existing` is what was remembered, if anything. */
  startLocal(
    existing: SavedConnection | null,
    progress: (message: string) => void,
    name?: string,
  ): Promise<{ saved: SavedConnection; server: LocalServer }>;
  /** After a hand-over, the remembered connection pointed at where the server went; null while this Mac still serves it. */
  afterHandover(saved: SavedConnection): Promise<SavedConnection | null>;
  /** Install a host on this computer that serves the account `credential` on `origin`. */
  installHost(origin: string, credential: string, name: string): Promise<void>;
}

async function bridgeFor(
  saved: SavedConnection & { connection: { mode: 'relay' } },
  patchHome: string,
): Promise<Bridge> {
  const relay = saved.connection.relay;
  const connection = RelayConnection.to(relay, {
    WebSocket: WebSocket as unknown as WebSocketCtor,
  });
  const { port } = saved.connection;
  const key = newBridgeKey();
  const bridge = await startBridge({ connect: () => connection.session(), port, key });
  publishBridgeKey(patchHome, port, key.value);
  addBridgeKeyToFetch(patchHome);
  return bridge;
}

/** Everything a remembered connection needs running on this Mac, and where the server is then reached. */
async function resume(saved: SavedConnection, opts: LaunchOptions): Promise<Launch> {
  const { connection, credential } = saved;
  if (connection.mode === 'local') {
    const moved = await opts.afterHandover(saved);
    if (moved) return resume(moved, opts);
    const { server } = await opts.startLocal(saved, () => undefined);
    return {
      origin: server.origin,
      address: server.address,
      credential,
      mode: 'local',
      firstRun: false,
      stop: () => server.stop(),
    };
  }
  if (connection.mode === 'relay') {
    const bridge = await bridgeFor(
      saved as SavedConnection & { connection: { mode: 'relay' } },
      opts.patchHome,
    );
    return {
      origin: bridge.origin,
      address: bridge.origin,
      credential,
      mode: 'relay',
      firstRun: false,
      stop: () => bridge.close(),
    };
  }
  return {
    origin: originOf(connection),
    address: originOf(connection),
    credential,
    mode: 'remote',
    firstRun: false,
    stop: async () => undefined,
  };
}

export async function launchPatch(opts: LaunchOptions): Promise<Launch> {
  const saved = opts.file.read();
  if (saved !== null) return resume(saved, opts);

  // A code works once. When pairing succeeded and the host install after it
  // failed, Try again must not spend the code a second time (it would fail with
  // "expired or used" and leave the first pairing as an orphan linked device):
  // the credential it gave is kept, and only the install is tried again.
  let paired: { key: string; joined: Joined } | null = null;
  for (;;) {
    const choice = await opts.ui.choose();
    try {
      if (choice.kind === 'local') {
        // What an earlier attempt got as far as saving is carried into this one.
        const { saved: made, server } = await opts.startLocal(
          opts.file.read(),
          (m) => opts.ui.progress(m),
          choice.name,
        );
        opts.file.write(made);
        return {
          origin: server.origin,
          address: server.address,
          credential: made.credential,
          mode: 'local',
          firstRun: true,
          stop: () => server.stop(),
        };
      }
      opts.ui.progress('pair');
      const who = { label: opts.label, deviceId: opts.deviceId };
      const key = choice.kind === 'code' ? `code:${choice.code}` : `remote:${choice.input.trim()}`;
      const joined: Joined =
        paired?.key === key
          ? paired.joined
          : choice.kind === 'code'
            ? await joinWithCode(choice.code, { ...who, relayUrl: opts.relayUrl })
            : await joinServer(choice.input, who);
      paired = { key, joined };
      const launched = await resume(joined, opts);
      if (choice.host) {
        try {
          opts.ui.progress('host');
          await opts.installHost(launched.origin, joined.credential, choice.host.name);
        } catch (e) {
          await launched.stop();
          throw e;
        }
      }
      opts.file.write(joined);
      paired = null;
      return {
        ...launched,
        firstRun: true,
        ...(choice.host ? { installedHost: true as const } : {}),
      };
    } catch (e) {
      const { message, detail } = describeFailure(e);
      opts.ui.fail(message, detail);
    }
  }
}
