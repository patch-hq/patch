// Each call is a Core-Telecom VoIP call (spec/07 § The call is a phone call).
// Kotlin cannot run under Node, so this pins the sources: Android, not the
// voice service, does the call's audio on Android 8+.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), 'utf8');
const telecom = read('../plugins/native/TelecomCall.kt');
const service = read('../plugins/native/VoiceAudioService.kt');

describe('the call is a Telecom call', () => {
  it('registers with Telecom, adds the call and makes it active', () => {
    expect(telecom).toContain('registerAppWithTelecom');
    expect(telecom).toContain('addCall(');
    expect(telecom).toContain('setActive()');
    expect(telecom).toContain('SUPPORTS_SET_INACTIVE');
  });

  it('hangs up with Telecom when the call ends, and holds it when paused', () => {
    expect(telecom).toMatch(/disconnect\(DisconnectCause\(DisconnectCause\.LOCAL\)\)/);
    expect(telecom).toContain('setInactive()');
    expect(service).toMatch(/if \(paused\) call\.hold\(\) else call\.resume\(\)/);
    expect(service).toMatch(/private fun endService\(\) \{\s+endTelecomCall\(\)/);
    expect(service).toMatch(/override fun onDestroy\(\) \{\s+endTelecomCall\(\)/);
  });

  it('takes a call the system held off hold once the other call has ended, but not one the user paused', () => {
    expect(telecom).toMatch(/onSetInactive = \{[\s\S]*?watchHold\(\)/);
    expect(telecom).toContain('audio.mode == AudioManager.MODE_NORMAL');
    expect(telecom).toMatch(/fun hold\(\) \{\s+if \(heldBySystem != null\) return/);
    expect(telecom).toMatch(/fun resume\(\) \{\s+stopWatchingHold\(\)/);
  });

  it('only asks Telecom to setActive when the call is on hold', () => {
    expect(telecom).toMatch(
      /if \(!onHold\) return\s+onHold = false\s+scope\.launch \{ apply\("setActive"\) \}/,
    );
  });

  it('passes what the system does to the call back to JS', () => {
    for (const e of ['"stop"', '"hold"', '"unhold"', '"mute"']) expect(telecom).toContain(e);
  });

  it("starts where Android puts a phone call (earpiece, or a headset), with no route policy of Patch's own", () => {
    expect(telecom).not.toContain('preferredStartingCallEndpoint');
    expect(telecom).not.toContain('speakerWhenNoHeadset');
    expect(telecom).not.toContain('getAvailableStartingCallEndpoints');
  });

  it('reports the call route Android has, and moves it earpiece ⇄ speaker on request', () => {
    expect(telecom).toContain('onEvent("route:$kind")');
    expect(telecom).toContain('requestEndpointChange(endpoint)');
    expect(telecom).toContain('TYPE_EARPIECE -> "earpiece"');
    expect(telecom).toMatch(/if \(ended\) return@collect/);
    expect(service).toContain('ACTION_SPEAKER');
    expect(service).toContain('reportRoute(');
  });

  it('plays call sounds on the call route from the first moment: pinned until Android reports one', () => {
    const sounds = read('../plugins/native/PatchCallSoundsModule.kt');
    expect(sounds).toContain('VoiceAudioService.route == null');
    expect(sounds).toContain('TYPE_BUILTIN_EARPIECE');
    expect(sounds).toContain('setPreferredDevice(null)');
    expect(service).toContain('PatchCallSoundsModule.followCallRoute()');
  });

  it('calls a direct line ready only once the microphone has delivered audio', () => {
    const mic = read('../plugins/native/PatchVoiceMicModule.kt');
    expect(mic).toContain('capture.awaitFirstFrame(');
    expect(read('../plugins/native/MicCapture.kt')).toContain('fun awaitFirstFrame');
  });

  it('leaves mode, focus and route to Android on 8+, setting them itself only below', () => {
    expect(service).toContain('Build.VERSION.SDK_INT >= Build.VERSION_CODES.O');
    for (const fn of [
      'requestAudioFocus() {\n    if (usesTelecom',
      'routeToHeadset() {\n    if (usesTelecom',
      'releaseHeadsetRoute() {\n    if (usesTelecom',
      'abandonAudioFocus() {\n    if (usesTelecom',
      'rerouteAfterDeviceChange() {\n    if (usesTelecom',
    ])
      expect(service).toContain(fn);
  });

  it('is in the build: the dependency and the source the prebuild writes', () => {
    expect(read('../android/app/build.gradle')).toContain('androidx.core:core-telecom:1.1.0');
    const plugin = read('../plugins/withConnectionService.js');
    expect(plugin).toContain("'TelecomCall.kt'");
    expect(plugin).toContain('androidx.core:core-telecom');
    expect(read('../android/app/src/main/java/dev/patchhq/app/TelecomCall.kt')).toBe(telecom);
    expect(read('../android/app/src/main/java/dev/patchhq/app/VoiceAudioService.kt')).toBe(service);
  });
});
