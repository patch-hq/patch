// Provisioning Claude Code on a host that has none (spec/02 § Agent backends).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PINS } from '@patch/auth';
import { resolveClaudeExecutable } from '../src/claudeExecutable.js';
import { installClaudeCode } from '../src/claudeInstall.js';
import { claudeBackendEntry } from '../src/host.js';

describe('installClaudeCode', () => {
  const PINNED = '#!/bin/sh\necho pinned claude\n';
  const pins = {
    version: '1.2.3',
    targets: {
      'test-x64': {
        url: 'https://claude.test/1.2.3/claude',
        bytes: PINNED.length,
        sha256: createHash('sha256').update(PINNED).digest('hex'),
      },
    },
  };
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'patch-claude-install-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const installFrom = (answer: () => Response) =>
    installClaudeCode({
      home,
      target: 'test-x64',
      pins,
      fetchImpl: (async () => answer()) as unknown as typeof fetch,
    });
  const found = () => resolveClaudeExecutable({ home, pathEnv: '', wellKnown: [] });

  it('installs the pinned build where the host looks for it, over an earlier one', async () => {
    for (const attempt of ['first', 'again']) {
      const r = await installFrom(() => new Response(PINNED));
      expect(r, attempt).toEqual({ ok: true, output: '' });
    }
    expect(execFileSync(found()!, { encoding: 'utf8' })).toBe('pinned claude\n');
  });

  it('installs nothing when what is served is not the pinned build', async () => {
    const r = await installFrom(() => new Response('#!/bin/sh\necho something else\n'));
    expect(r.ok).toBe(false);
    expect(r.problem).toBe("Claude Code couldn't be installed on this computer.");
    expect(r.output).toMatch(/does not match the pin/);
    expect(found()).toBeUndefined();
    expect(existsSync(join(home, '.local/share/claude/versions/1.2.3'))).toBe(false);
  });

  it('says a failed download in plain words, and keeps the cause for the log', async () => {
    const r = await installFrom(() => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
    });
    expect(r).toEqual({
      ok: false,
      problem: "Couldn't download Claude Code. Check your internet connection.",
      output: 'fetch failed: Error: getaddrinfo ENOTFOUND',
    });
  });

  it('pins a build for every platform a host is built for', () => {
    expect(Object.keys(PINS.claude.targets)).toEqual(
      expect.arrayContaining(['darwin-arm64', 'linux-arm64', 'linux-x64']),
    );
  });
});

describe('claudeBackendEntry', () => {
  const base = { version: null, credentialOk: true };
  it('reports an install in progress, and a failed one with its reason', () => {
    expect(
      claudeBackendEntry({ ...base, executableResolved: false, provision: { state: 'installing' } })
        .state,
    ).toBe('installing');
    const failed = claudeBackendEntry({
      ...base,
      executableResolved: false,
      provision: { state: 'failed', error: 'no network' },
    });
    expect(failed).toMatchObject({ state: 'failed', error: 'no network' });
  });
  it('is absent with no executable, and present or logged out once there is one', () => {
    expect(claudeBackendEntry({ ...base, executableResolved: false }).state).toBe('absent');
    expect(
      claudeBackendEntry({ ...base, executableResolved: true, provision: { state: 'present' } })
        .state,
    ).toBe('present');
    expect(
      claudeBackendEntry({ version: null, credentialOk: false, executableResolved: true }).state,
    ).toBe('logged-out');
  });
});
