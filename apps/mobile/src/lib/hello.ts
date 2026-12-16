// The phone's hello. What the server's answer to it says about the credential
// is read by `verdictOfFrame` / `verdictOfClose` in @patch/wire, shared with
// web and desktop.

import { WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { mobileBuildInfo } from './buildInfo';
import { deviceIdentity } from './deviceIdentity';

/** The hello this phone opens every socket with. */
export function helloFrame(credential: string): WireEvent {
  // Report what this phone is really running (native APK version + the JS
  // bundle actually executing) so the update panel can spot a phone left
  // behind — spec/11 § Version reporting.
  const build = mobileBuildInfo();
  return {
    type: 'hello',
    // Patch Voice says surface-mobile too: the hello's list of client types is closed, and the
    // server takes the surface's kind from the credential. Only pairing declares surface-voice-app.
    clientType: 'surface-mobile',
    clientVersion: build.version,
    protocol: WIRE_PROTOCOL_VERSION,
    ...(build.gitSha ? { clientGitSha: build.gitSha } : {}),
    ...(build.builtAt ? { clientBuiltAt: build.builtAt } : {}),
    ...(build.nativeVersion ? { clientNativeVersion: build.nativeVersion } : {}),
    auth: credential,
    ...deviceIdentity(),
  };
}
