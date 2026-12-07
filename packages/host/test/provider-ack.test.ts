// Whether the provider took a turn's message is read from the records the turn produced
// (spec/12 § Continue). The fixtures are the first records of a real Claude Code runner
// log: setup replies, then `command_lifecycle: queued` once the message is in.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { acknowledged, runnerAcknowledged } from '../src/providerAck.js';

const setup = [
  { type: 'control_response', response: { subtype: 'success', request_id: 'a' } },
  { type: 'control_response', response: { subtype: 'success', request_id: 'b' } },
];
const queued = { type: 'command_lifecycle', command_uuid: 'u1', state: 'queued', uuid: 'x' };

describe('acknowledged', () => {
  it('is false for setup replies and refusals alone', () => {
    expect(acknowledged(setup)).toBe(false);
    expect(acknowledged([...setup, { type: 'error', message: 'overloaded' }])).toBe(false);
    expect(acknowledged([])).toBe(false);
  });

  it('is true once the provider writes output for the message', () => {
    expect(acknowledged([...setup, queued])).toBe(true);
    expect(acknowledged([{ type: 'assistant' }])).toBe(true);
  });

  it('reads the notifications a Codex or ACP agent sends once it holds the turn', () => {
    expect(acknowledged([{ method: 'thread/started' }])).toBe(false);
    expect(acknowledged([{ method: 'turn/started' }])).toBe(true);
    expect(acknowledged([{ method: 'session/update' }])).toBe(true);
  });
});

describe('runnerAcknowledged', () => {
  const log = pino({ level: 'silent' });
  function turnDir(out: unknown[] | undefined, localId = 'L1') {
    const turnsDir = mkdtempSync(join(tmpdir(), 'patch-ack-'));
    const dir = join(turnsDir, 'c1');
    mkdirSync(dir);
    writeFileSync(join(dir, 'turn.json'), JSON.stringify({ chatId: 'c1', localId }));
    if (out) writeFileSync(join(dir, 'out.jsonl'), out.map((r) => JSON.stringify(r)).join('\n'));
    return { turnsDir } as never;
  }

  it('is true for a cut turn whose runner log holds the queued record', () => {
    expect(runnerAcknowledged(turnDir([...setup, queued]), 'c1', 'L1', log)).toBe(true);
  });

  it('is false when the log holds only setup replies, or none', () => {
    expect(runnerAcknowledged(turnDir(setup), 'c1', 'L1', log)).toBe(false);
    expect(runnerAcknowledged(turnDir(undefined), 'c1', 'L1', log)).toBe(false);
  });

  it('is false for another turn’s directory', () => {
    expect(runnerAcknowledged(turnDir([queued], 'L2'), 'c1', 'L1', log)).toBe(false);
  });
});
