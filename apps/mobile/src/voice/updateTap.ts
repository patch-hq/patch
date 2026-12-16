// A tap on Patch Voice's "ready to install" notification (src/lib/apkInstall.ts
// stageApk): install the staged build. The phone app routes this through its
// notification resolver, which reads the version out of `patch-<version>.apk`;
// Patch Voice's file is `patch-voice-<version>.apk`.

/** What the tapped notification asks Patch Voice to install, or null when it is not an update. */
export function updateTapOf(
  data: Record<string, unknown>,
): { url: string; version: string } | null {
  if (data['kind'] !== 'app-update') return null;
  const url = data['deepLink'];
  if (typeof url !== 'string' || url === '') return null;
  const version = /patch-voice-([^/]+)\.apk$/.exec(url)?.[1];
  return version === undefined ? null : { url, version };
}
