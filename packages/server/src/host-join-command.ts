// The one command that adds a machine (spec/11 § Host installation). The join code is always
// in the environment, never in an argument another user of the machine can read.

import { encodePairingUri, type PairingRelay } from '@patch/wire';
import { RELEASE_REPO } from './release-channel.js';

/** The release a relay-only command installs from, and the digest signed for its `install-host.sh`. */
export interface ReleaseInstaller {
  tag: string;
  sha256: string;
}

/** For a server with a public address: the script and the build both come from it. */
export function publicJoinCommand(publicUrl: string, nonce: string): string {
  return `curl -fsSL ${publicUrl}/api/daemon/install.sh | PATCH_JOIN_CODE='${nonce}' sh`;
}

/**
 * For a server with none: the script comes from GitHub, where whoever can edit a release can
 * replace it, and it carries the key everything after it is checked with. So it runs only if
 * it is the file this server's own signed release names.
 */
export function relayJoinCommand(
  installer: ReleaseInstaller,
  nonce: string,
  relay: PairingRelay,
): string {
  const url = `https://github.com/${RELEASE_REPO}/releases/download/${installer.tag}/install-host.sh`;
  const code = encodePairingUri({ nonce, relay, release: installer.tag });
  const script = [
    `f=$(mktemp) && trap "rm -f $f" EXIT && curl -fsSL ${url} -o "$f" || exit 1`,
    `{ sha256sum "$f" 2>/dev/null || shasum -a 256 "$f"; } | grep -q "^${installer.sha256} " || { echo "patch install: the install script is not the one your server names; nothing was run" >&2; exit 65; }`,
    'sh "$f"',
  ].join('; ');
  return `PATCH_JOIN_CODE='${code}' sh -c '${script}'`;
}
