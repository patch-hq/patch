// A host from before MCP tokens belonged to the account kept them in its own
// secrets.json, named by a server's `tokenSecret`. The first run of this version
// gives each to the account by the server's address, then deletes the file. The
// owner's Home Assistant token must survive that and still reach the server as a header.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { handOffToAccount } from '../src/handoff.js';
import { HostStateStore } from '../src/hostState.js';
import { setMcpTokens } from '../src/mcpClient.js';

const logger = pino({ level: 'silent' });
const URL_HA = 'http://homeassistant.local:8123/api/mcp';
const server = { name: 'home-assistant', url: URL_HA, enabled: true, voice: true, voiceOff: [] };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-token-handoff-'));
});
afterEach(() => {
  setMcpTokens({});
  rmSync(home, { recursive: true, force: true });
});

const handOff = (store: HostStateStore): WireEvent[] => {
  const sent: WireEvent[] = [];
  handOffToAccount({
    hostId: 'h1',
    patchHome: home,
    claudeHome: home,
    logger,
    store,
    send: (e) => void sent.push(e),
  });
  return sent;
};

describe('a host with a secrets.json and a server naming one of its entries', () => {
  it('keeps the file and says so when it cannot be read', () => {
    writeFileSync(join(home, 'host.json'), JSON.stringify({ harnessMcpServers: [server] }));
    writeFileSync(join(home, 'secrets.json'), '{ not json');
    expect(handOff(new HostStateStore(home))).toEqual([]);
    expect(existsSync(join(home, 'secrets.json'))).toBe(true);
  });
});
