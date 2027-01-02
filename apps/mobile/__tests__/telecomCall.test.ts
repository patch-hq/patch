// Each call is a Core-Telecom VoIP call (spec/07 § The call is a phone call).
// Kotlin cannot run under Node, so this pins the sources: Android, not the
// voice service, does the call's audio.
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
    expect(telecom).toMatch(/fun end\(cause: Int = DisconnectCause\.LOCAL\)/);
    expect(telecom).toMatch(/disconnect\(DisconnectCause\(cause\)\)/);
    expect(telecom).toContain('setInactive()');
    expect(service).toMatch(/if \(state\.paused\) \{\s+held\.hold\(\)/);
    expect(service).toMatch(
      /private fun endService\(\) \{\s+callPaused = false\s+endTelecomCall\(\)/,
    );
    expect(service).toMatch(/override fun onDestroy\(\) \{[\s\S]*?\n    endTelecomCall\(\)/);
  });

  it('takes a call the system held off hold once the other call has ended, but not one the user paused', () => {
    expect(telecom).toMatch(/onSetInactive = \{[\s\S]*?watchHold\(\)/);
    expect(telecom).toContain('audio.mode == AudioManager.MODE_NORMAL');
    expect(telecom).toMatch(/fun hold\(\) \{\s+if \(heldBySystem != null\) return/);
    expect(telecom).toMatch(/fun resume\(\) \{\s+stopWatchingHold\(\)/);
  });

  it('lets a paused or held call go of Telecom, which would pin the audio mode, and registers it again on resume', () => {
    // A held Telecom call keeps the audio mode in communication and the Bluetooth link up.
    expect(telecom).toMatch(/fun hold\(\) \{[\s\S]*?release\(\)\s+\}/);
    expect(telecom).toMatch(/onSetInactive = \{[\s\S]*?release\(\)[\s\S]*?watchHold\(\)/);
    expect(telecom).toMatch(
      /private fun release\(\) \{[\s\S]*?registrations\.letGo\(DisconnectCause\.LOCAL\)[\s\S]*?hangUp\(c, DisconnectCause\.LOCAL\)/,
    );
    expect(telecom).toContain('c.disconnect(DisconnectCause(cause))');
    expect(telecom).toMatch(
      /fun resume\(\) \{[\s\S]*?if \(!onHold\) return[\s\S]*?register\(name, to, /,
    );
    // Our own disconnect is not the system hanging up: letting the call go makes it no longer current.
    expect(telecom).toMatch(/fun ifCurrent/);
  });

  it('hangs up a call let go of while Android was still taking it, when it arrives', () => {
    expect(telecom).toMatch(
      /if \(!registrations\.arrived\(request, this\)\) \{\s+launch \{ hangUp\(this@addCall, /,
    );
    // Cancelling the scope would abandon the request, and leave Android holding the call.
    expect(telecom).not.toContain('scope.cancel()');
  });

  it('reads the phone own outputs while the call is let go, so a headset arriving can resume it', () => {
    expect(telecom).toMatch(/private fun release\(\) \{[\s\S]*?outputWatch\.start\(\)/);
    expect(telecom).toMatch(/fun resume\(\) \{[\s\S]*?outputWatch\.stop\(\)/);
    const watch = read('../plugins/native/OutputWatch.kt');
    expect(watch).toContain('registerAudioDeviceCallback');
    expect(watch).toContain('unregisterAudioDeviceCallback');
    expect(watch).toContain('CallAudio.watched(');
    expect(read('../plugins/withConnectionService.js')).toContain("'OutputWatch.kt'");
  });

  it('passes what the system does to the call back to JS', () => {
    for (const e of ['"hangup"', '"hold"', '"unhold"', '"mute"']) expect(telecom).toContain(e);
  });

  it('pauses on a hang-up from a headset button, a car or a watch, letting the call go so it can resume', () => {
    expect(telecom).toMatch(
      /onDisconnect = \{[\s\S]*?ifCurrent \{\s+registrations\.letGo\(DisconnectCause\.LOCAL\)\s+hold\(\)\s+onEvent\("hangup"\)/,
    );
    expect(service).toContain(
      'listener != null -> listener.invoke(if (event == "hangup") "pause" else event)',
    );
    expect(service).toContain('event == "hangup" -> declineRing(ringing.callId)');
  });

  it('resumes a paused call from a headset play button, through a media session live only while paused', () => {
    const button = read('../plugins/native/CallMediaButton.kt');
    expect(button).toContain('override fun onPlay() = play()');
    expect(button).toContain('PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PLAY_PAUSE');
    expect(button).toContain('session.isActive = paused');
    expect(service).toContain('CallMediaButton(this) { actionListener?.invoke("resume") }');
    expect(service).toContain('mediaButton.paused(state.paused)');
    expect(service).toMatch(/override fun onDestroy\(\) \{[\s\S]*?mediaButton\.release\(\)/);
    expect(read('../plugins/withConnectionService.js')).toContain("'CallMediaButton.kt'");
    expect(read('../android/app/src/main/java/dev/patchhq/app/CallMediaButton.kt')).toBe(button);
  });

  it('starts on the endpoint CallAudio chooses from those Android offers before the call exists', () => {
    expect(telecom).toContain('getAvailableStartingCallEndpoints()');
    expect(telecom).toContain('preferredStartingCallEndpoint = CallAudio.chooseStarting(starting');
  });

  it('follows the proximity sensor between the speaker and the earpiece, screen off at the ear', () => {
    expect(telecom).toContain('CallProximity(context)');
    expect(telecom).toContain('CallAudio.phoneOutputFor(near, CallAudio.currentKind())');
    expect(telecom).toContain('proximity.screenOffWhenNear(');
    expect(telecom).toContain('proximity.stop()');
  });

  it('publishes the outputs Android offers and the one in use, and moves the call on request', () => {
    expect(telecom).toContain('CallAudio.offered(');
    expect(telecom).toContain('CallAudio.using(');
    expect(telecom).toContain('requestEndpointChange(endpoint)');
    expect(telecom).toMatch(/CallAudio\.clear\(\)/);
  });

  it('leaves mode, focus, route and Bluetooth to Telecom: the voice service sets none of them', () => {
    for (const api of [
      'AudioManager',
      'requestAudioFocus',
      'AudioFocusRequest',
      'setCommunicationDevice',
      'startBluetoothSco',
      'isSpeakerphoneOn',
      'AudioDeviceCallback',
    ])
      expect(service).not.toContain(api);
  });

  it('plays call sounds with no routing of their own: they follow the call', () => {
    const sounds = read('../plugins/native/PatchCallSoundsModule.kt');
    expect(sounds).not.toContain('setPreferredDevice');
    expect(sounds).not.toContain('AudioDeviceInfo');
  });

  it('calls a direct line ready only once the microphone has delivered audio', () => {
    const mic = read('../plugins/native/PatchVoiceMicModule.kt');
    expect(mic).toContain('capture.awaitFirstFrame(');
    expect(read('../plugins/native/MicCapture.kt')).toContain('fun awaitFirstFrame');
  });

  it('is in the build: the dependency and the sources the prebuild writes', () => {
    expect(read('../android/app/build.gradle')).toContain('androidx.core:core-telecom:1.1.0');
    const plugin = read('../plugins/withConnectionService.js');
    for (const file of [
      'TelecomCall.kt',
      'CallAudio.kt',
      'CallNotification.kt',
      'TransientFocus.kt',
    ])
      expect(plugin).toContain(`'${file}'`);
    expect(read('../android/app/src/main/java/dev/patchhq/app/TelecomCall.kt')).toBe(telecom);
    expect(read('../android/app/src/main/java/dev/patchhq/app/VoiceAudioService.kt')).toBe(service);
  });
});
