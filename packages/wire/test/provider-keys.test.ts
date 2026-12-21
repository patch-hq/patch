import { HOST_REQUIRED } from './support/hostRequired.js';
import { describe, expect, it } from 'vitest';
import {
  HostInfoEvent,
  PROVIDER_KEYS,
  ProviderKeyId,
  SharedSecrets,
  accountKeyIds,
  providerKeyInfo,
  providerKeyLine,
  providerKeyStatus,
} from '../src/index.js';

describe('provider key catalogue', () => {
  it('lists every id once, and names none by an environment variable', () => {
    expect(PROVIDER_KEYS.map((k) => k.id)).toEqual(ProviderKeyId.options);
    for (const k of PROVIDER_KEYS) expect(Object.keys(k)).not.toContain('envVar');
  });

  it('includes Anthropic', () => {
    expect(providerKeyInfo('anthropic').label).toBe('Anthropic');
  });

  it('is carried by the shared secrets the server sends to every host', () => {
    const secrets = SharedSecrets.parse({
      claude: [],
      codex: [],
      providerKeys: { anthropic: 'sk-ant-example-not-real-000', groq: 'gsk_example_not_real_000' },
    });
    expect(Object.keys(secrets.providerKeys).sort()).toEqual(['anthropic', 'groq']);
  });
});

describe('account keys', () => {
  it('reads which keys the account holds from the summary a surface already has', () => {
    expect(
      accountKeyIds([
        { id: 'groq', set: true },
        { id: 'openai', set: false },
        { id: 'anthropic', set: true },
      ]),
    ).toEqual({ groq: true, openai: false, anthropic: true });
  });
});

describe('host.host', () => {
  it('carries no key state: the account holds the keys, not the host', () => {
    const host = {
      type: 'host.host',
      ...HOST_REQUIRED,
      hostId: 'h1',
      hostName: 'h1',
      platform: 'linux',
      arch: 'x64',
      hostVersion: '1.0.0',
      updateAvailable: false,
      permissionModeDefault: 'default',
      runsManager: true,
      backends: [],
      components: [],
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
    };
    expect(HostInfoEvent.safeParse(host).success).toBe(true);
    expect(
      HostInfoEvent.safeParse({ ...host, voiceKeys: { gemini: true, openai: true, groq: true } })
        .success,
    ).toBe(false);
    expect(HostInfoEvent.safeParse({ ...host, providerKeys: [] }).success).toBe(false);
  });
});

describe('the status line of a key', () => {
  const at = '2026-12-01T00:00:00Z';
  it.each([
    [{ set: false }, 'Not set'],
    [{ set: true }, 'Checking…'],
    [{ set: true, check: { status: 'ok', checkedAt: at } }, 'Working'],
    [
      { set: true, check: { status: 'limited', checkedAt: at } },
      'Missing permissions. Make a new key with all permissions on.',
    ],
    [{ set: true, check: { status: 'rejected', checkedAt: at } }, 'Key refused. Replace it.'],
    [
      { set: true, check: { status: 'rejected', needsWorkspace: true, checkedAt: at } },
      'This key needs a workspace. Add its ID.',
    ],
    [
      { set: true, check: { status: 'unreachable', checkedAt: at } },
      "Couldn't check the key. Try again later.",
    ],
  ] as const)('%j reads %s', (entry, line) => {
    expect(providerKeyLine(entry)).toBe(line);
  });

  it('gives the tone with the line: green only when working, a problem for any fault', () => {
    const tone = (entry: Parameters<typeof providerKeyStatus>[0]) => providerKeyStatus(entry).tone;
    expect(tone({ set: false })).toBe('neutral');
    expect(tone({ set: true })).toBe('neutral');
    expect(tone({ set: true, check: { status: 'ok', checkedAt: at } })).toBe('ok');
    for (const status of ['limited', 'rejected', 'unreachable'] as const) {
      expect(tone({ set: true, check: { status, checkedAt: at } })).toBe('problem');
    }
  });
});
