// The host's own relay bridge: the bridge (@patch/relay/bridge) under a fresh key, the key published
// for this user's other processes, and this process's requests carrying it (spec/02 § Local listeners).

import type { RelayClient } from '@patch/relay';
import { startBridge, type Bridge } from '@patch/relay/bridge';
import { addBridgeKeyToFetch, newBridgeKey, publishBridgeKey } from '@patch/wire/bridge-key';

export async function startKeyedBridge(opts: {
  patchHome: string;
  port: number;
  connect: () => Promise<RelayClient>;
}): Promise<Bridge> {
  const key = newBridgeKey();
  const bridge = await startBridge({ connect: opts.connect, port: opts.port, key });
  publishBridgeKey(opts.patchHome, Number(new URL(bridge.origin).port), key.value);
  addBridgeKeyToFetch(opts.patchHome);
  return bridge;
}
