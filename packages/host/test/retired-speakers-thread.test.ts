// The retired Speakers thread's working folder is removed from the Patch home
// when it holds nothing, and left (and said) when it holds anything.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import {
  removeRetiredSpeakersFolder,
  retiredSpeakersFolder,
} from '../src/retiredSpeakersThread.js';

const silent = pino({ level: 'silent' });

describe('the retired Speakers thread folder', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'patch-speakers-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('is removed when its files are empty, and the Manager folder is untouched', () => {
    const folder = retiredSpeakersFolder(home);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'CLAUDE.md'), '');
    writeFileSync(join(folder, 'broadcasts.jsonl'), '');
    mkdirSync(join(home, 'threads', 'manager'), { recursive: true });
    expect(removeRetiredSpeakersFolder(home, silent)).toBe('removed');
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(home, 'threads', 'manager'))).toBe(true);
  });

  it('is kept when the person wrote into it', () => {
    const folder = retiredSpeakersFolder(home);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'CLAUDE.md'), 'mine');
    expect(removeRetiredSpeakersFolder(home, silent)).toBe('kept');
    expect(existsSync(join(folder, 'CLAUDE.md'))).toBe(true);
  });

  it('is absent when there was none', () => {
    expect(removeRetiredSpeakersFolder(home, silent)).toBe('absent');
  });
});
