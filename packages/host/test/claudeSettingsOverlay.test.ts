// The account's Claude Code settings laid over this host's settings.json (spec/02 § Provider settings).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { overlayClaudeSettings } from '../src/claudeSettingsOverlay.js';

let home: string;
const file = (): Record<string, unknown> =>
  JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-overlay-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the shared Claude Code settings on a host', () => {
  it('sets the keys the account has and leaves this host’s own keys alone', () => {
    writeFileSync(join(home, 'settings.json'), '{"local":1,"model":"haiku"}');
    const managed = overlayClaudeSettings(home, '{"model":"opus","theme":"dark"}', []);
    expect(managed).toEqual(['model', 'theme']);
    expect(file()).toEqual({ local: 1, model: 'opus', theme: 'dark' });
  });

  it('removes a key it set before and the account dropped, but never one it did not set', () => {
    writeFileSync(join(home, 'settings.json'), '{"local":1,"model":"opus","theme":"dark"}');
    const managed = overlayClaudeSettings(home, '{"model":"opus"}', ['model', 'theme']);
    expect(managed).toEqual(['model']);
    expect(file()).toEqual({ local: 1, model: 'opus' });
  });

  it('does not rewrite a file that already says the same', () => {
    writeFileSync(join(home, 'settings.json'), '{"model":"opus"}');
    const before = readFileSync(join(home, 'settings.json'), 'utf8');
    overlayClaudeSettings(home, '{"model":"opus"}', ['model']);
    expect(readFileSync(join(home, 'settings.json'), 'utf8')).toBe(before);
  });

  it('says so when the file or the account’s text is not a JSON object', () => {
    writeFileSync(join(home, 'settings.json'), '[1]');
    expect(() => overlayClaudeSettings(home, '{}', [])).toThrow(/JSON object/);
    expect(() => overlayClaudeSettings(home, 'nope', [])).toThrow();
  });
});
