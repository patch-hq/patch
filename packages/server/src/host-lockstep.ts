// The server and every host run one version. A release ships both, but a host that was asleep, off or cut off
// at the time comes back on the old build — and on 2026-09-30 an old host that
// could not read the new server's greeting sat wedged until it was updated by
// hand. So the server checks every host as it connects and, when the host is
// too old and the matching build is published, tells it to update.

import { compareVersions } from '@patch/wire';

/**
 * The build to tell a host to stage ahead of a server restart: the published
 * host build when it is newer than the server running now (a release has been
 * mirrored and the server has not restarted into it yet) and the host is not
 * already on it. Null when there is nothing to stage.
 */
export function hostStageTarget(opts: {
  serverVersion: string;
  hostVersion: string;
  publishedVersion: string | null;
}): string | null {
  const { publishedVersion } = opts;
  const overServer = compareVersions(publishedVersion, opts.serverVersion);
  const overHost = compareVersions(publishedVersion, opts.hostVersion);
  return overServer !== null && overServer > 0 && overHost !== null && overHost > 0
    ? publishedVersion
    : null;
}
