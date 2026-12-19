import { describe, expect, it } from 'vitest';
import { decode } from '../src/index.js';

// A host built before the cross-host audio relay (0.1.1286 and earlier)
// sends `host.host` with no `audioRelayHost`. When the field was required
// the server dropped every such report, so an older host's backends,
// components and voice state went stale the moment the server was deployed
// ahead of it.
describe('host.host from a host that predates the audio relay', () => {
  const report = {
    type: 'host.host',
    hostId: 'host-a',
    hostName: 'Hetzner',
    platform: 'linux',
    arch: 'x64',
    hostVersion: '0.1.1286',
    updateAvailable: true,
    permissionModeDefault: 'bypassPermissions',
    defaultModel: 'claude-opus-5-5',
    runsManager: true,
    backends: [{ id: 'claude-code', label: 'Claude Code', version: '2.1.220', state: 'present' }],
    components: [{ id: 'kokoro', label: 'Kokoro TTS', bytes: 340_000_000, state: 'installed' }],
    voiceLocal: { whisper: false, parakeet: false, kokoro: false },
    voiceCatalog: {},
    autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
  };

  it('decodes with an audioRelayHost, which is ignored', () => {
    const ev = decode(JSON.stringify({ ...report, audioRelayHost: '127.0.0.1:3003' }));
    expect(ev.type).toBe('host.host');
  });

  it('decodes without an audioRelayHost', () => {
    const ev = decode(JSON.stringify(report));
    expect(ev.type).toBe('host.host');
    expect((ev as { audioRelayHost?: string }).audioRelayHost).toBeUndefined();
  });
});
