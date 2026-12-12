// A chat's Codex process outlives the host (spec/02 § Chat sessions); what a reattach
// replays and what survives two restarts is exercised against a real runner in
// codex-session.integration.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DurableCodexProcess as CodexProcess } from '../src/codexDurable.js';
import {
  inspectTurn,
  resetDurableTurnsForTest,
  type DurableTurnConfig,
} from '../src/durableTurn.js';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

afterEach(() => resetDurableTurnsForTest());

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'patch-codex-durable-'));
  const config: DurableTurnConfig = {
    turnsDir: join(root, 'turns'),
    runner: {
      command: process.execPath,
      args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
    },
  };
  return { config };
}

describe('a durable Codex process', () => {
  it("waits for a previous turn's runner to go before a new codex turn starts over its directory", async () => {
    const { config } = setup();
    const dir = join(config.turnsDir, 'cw');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'cw', localId: 'old' }));
    writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: process.pid, protocol: 1 }));
    writeFileSync(join(dir, 's'), '');
    expect(inspectTurn(config, 'cw')?.state).toBe('live');
    setTimeout(() => writeFileSync(join(dir, 'exit.json'), '{}'), 300);
    const next = new CodexProcess({ config, chatId: 'cw', localId: 'new', log });
    await next.awaitPreviousRunnerGone();
    expect(inspectTurn(config, 'cw')?.state).toBe('exited');
  });
});
