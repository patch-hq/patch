import { describe, expect, test } from 'vitest';
import {
  speakersRecognised,
  splitByUse,
  UNUSED_AFTER_MS,
  voiceDeviceState,
  type DeviceUseFacts,
} from '../src/audio.js';

const NOW = 1_800_000_000_000;
const dev = (over: Partial<DeviceUseFacts & { surfaceId: string }>) => ({
  surfaceId: 'x',
  issuedAt: Math.floor(NOW / 1000),
  lastSeenAt: NOW as number | null,
  status: 'offline' as const,
  isCurrent: false,
  ...over,
});

describe('splitByUse', () => {
  test('keeps a device seen within the month, and sets aside one not seen for longer', () => {
    const recent = dev({ surfaceId: 'recent', lastSeenAt: NOW - UNUSED_AFTER_MS + 1000 });
    const old = dev({ surfaceId: 'old', lastSeenAt: NOW - UNUSED_AFTER_MS - 1000 });
    const { active, unused } = splitByUse([recent, old], NOW);
    expect(active.map((d) => d.surfaceId)).toEqual(['recent']);
    expect(unused.map((d) => d.surfaceId)).toEqual(['old']);
  });

  test('never sets aside this device or one that is online', () => {
    const long = NOW - 2 * UNUSED_AFTER_MS;
    const here = dev({ surfaceId: 'here', lastSeenAt: long, isCurrent: true });
    const live = dev({ surfaceId: 'live', lastSeenAt: long, status: 'online' });
    expect(splitByUse([here, live], NOW).unused).toEqual([]);
  });

  test('judges a device that has never connected by when it was set up', () => {
    const issued = Math.floor((NOW - 2 * UNUSED_AFTER_MS) / 1000);
    expect(splitByUse([dev({ lastSeenAt: null, issuedAt: issued })], NOW).unused).toHaveLength(1);
    expect(splitByUse([dev({ lastSeenAt: null })], NOW).active).toHaveLength(1);
  });
});

describe('voiceDeviceState', () => {
  test('Online, Offline, and Waiting for a device nobody has connected yet', () => {
    expect(voiceDeviceState({ status: 'online', lastSeenAt: null }).text).toBe('Online');
    expect(voiceDeviceState({ status: 'offline', lastSeenAt: 5 }).text).toBe('Offline');
    expect(voiceDeviceState({ status: 'offline', lastSeenAt: null })).toEqual({
      text: 'Waiting for device',
      state: 'wait',
    });
  });
});

describe('speakersRecognised', () => {
  test('only the OpenAI voice agent tells voices apart', () => {
    expect(speakersRecognised('proxy', 'openai')).toBe(true);
    expect(speakersRecognised('proxy', 'gemini')).toBe(false);
    expect(speakersRecognised('proxy', 'elevenlabs')).toBe(false);
    expect(speakersRecognised('direct', 'openai')).toBe(false);
  });
});
