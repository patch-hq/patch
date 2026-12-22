// A shared voice device as tests start one: by default the owner trusts
// everyone at it, so a test about something else can act as the owner.

import { SpeakerGate, type DeviceVoiceDeps } from '../../src/audio/deviceVoice.js';

export function sharedDevice(overrides: Partial<DeviceVoiceDeps> = {}): DeviceVoiceDeps {
  return { trusted: () => true, profiles: () => [], guestPrompt: () => 'GUEST', ...overrides };
}

export function sharedGate(overrides: Partial<DeviceVoiceDeps> = {}): SpeakerGate {
  return new SpeakerGate(sharedDevice(overrides), 'surface-1');
}
