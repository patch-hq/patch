// Group H1 (spec/11-deployment.md): the production deploy artifacts encode a
// hard contract that the spec calls out explicitly.
//
//   - patch-server runs as a native systemd user service from an installed
//     RELEASE (scripts/build-server.mjs), never from a git checkout.
//   - packages/server/release/patch-server: the launcher. Points the server at
//     the install home's data/downloads and the release's own web/, stamps the
//     build from the release's build-info.json, and never sets
//     ANTHROPIC_API_KEY (spec/10-auth.md "Claude OAuth — non-negotiable").
//   - The installer Caddyfile sends the audio plane to the server, not a host.

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');

const launcher = read('packages/server/release/patch-server');
const installer = read('packages/server/release/install');

describe('H1 deploy artifacts — the server release launcher', () => {
  // What the systemd unit execs. The unit is written by the installer, outside
  // the repo; the launcher and installer are the version-controlled contract.
  it('runs the release it sits in, resolved through symlinks', () => {
    expect(launcher).toMatch(/pwd -P/);
    expect(launcher).toMatch(/\$\{REL\}\/server\/dist\/index\.js/);
  });

  it('points the server at the install home, never a checkout', () => {
    expect(launcher).toMatch(/PATCH_DATA_DIR="\$\{PATCH_SERVER_HOME\}\/data"/);
    expect(launcher).toMatch(/PATCH_DOWNLOADS_DIR="\$\{PATCH_SERVER_HOME\}\/downloads"/);
    expect(launcher).toMatch(/PATCH_WEB_DIST="\$\{REL\}\/web"/);
    expect(launcher.replace(/^\s*#.*$/gm, '')).not.toMatch(/deploy\//);
  });

  it('stamps the build from the release, not from git', () => {
    expect(launcher).toMatch(/build-info\.json/);
    expect(launcher).toMatch(/PATCH_VERSION=/);
    expect(launcher).toMatch(/PATCH_GIT_SHA=/);
    const code = launcher.replace(/^\s*#.*$/gm, '');
    expect(code).not.toMatch(/\bgit\b/);
  });

  it('never sets ANTHROPIC_API_KEY (spec/10 OAuth)', () => {
    // Claude Code auth is OAuth; the host additionally strips the key at
    // query() time. The server's env must not reintroduce it.
    expect(launcher).not.toMatch(/^\s*(export\s+)?ANTHROPIC_API_KEY\s*=/m);
    expect(installer).not.toMatch(/ANTHROPIC_API_KEY/);
  });
});

// spec/07 § Reaching a host's audio WSS: `/audio/:sessionId` is served
// by the SERVER, which relays it to the chat's own host. Proxying it straight
// to the local host's :3003 (what this installer and prod's Caddy once did)
// sends a session for a chat on another host to a host that has never
// heard of it: "session_not_found: chat not found: <id>". `/device/*` is the
// server's too: voice devices connect to the server (spec/16).
describe('H1 deploy artifacts — the installer Caddyfile routes the audio plane', () => {
  const printed = execFileSync(
    'sh',
    [
      join(repoRoot, 'packages/server/release/install-server.sh'),
      '--print-caddyfile',
      '--domain',
      'patch.example.test',
    ],
    { encoding: 'utf8' },
  );

  it('sends /audio/* to the server, which relays it to the owning host', () => {
    expect(printed).not.toMatch(/\/audio\/\*[^\n]*\n[^\n]*reverse_proxy @\w+ 127\.0\.0\.1:3003/);
    const audioMatcher = printed.match(/@(\w+) path ([^\n]*)/g) ?? [];
    for (const line of audioMatcher) expect(line).not.toContain('/audio/');
  });

  it('sends /device/* to the server too: voice devices connect there', () => {
    expect(printed).not.toContain('/device/');
    expect(printed).not.toContain('3003');
  });
});
