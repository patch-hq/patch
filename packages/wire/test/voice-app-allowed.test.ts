import { describe, expect, it } from 'vitest';
import { isVoiceAppAddress } from '../src/voice-app-allowed.js';

describe('isVoiceAppAddress', () => {
  it('takes empty, https and loopback http', () => {
    expect(isVoiceAppAddress('')).toBe(true);
    expect(isVoiceAppAddress('https://voice.example.com')).toBe(true);
    expect(isVoiceAppAddress('https://voice.example.com:8443/')).toBe(true);
    expect(isVoiceAppAddress('http://127.0.0.1:3970')).toBe(true);
    expect(isVoiceAppAddress('http://localhost:3970')).toBe(true);
  });

  it('refuses other http, other schemes, credentials and junk', () => {
    expect(isVoiceAppAddress('http://voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('ftp://voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('https://user:pw@voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('voice.example.com')).toBe(false);
    expect(isVoiceAppAddress(' ')).toBe(false);
  });
});
