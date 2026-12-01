// MicCapture can't run under Node, so this pins its source. The capture must use
// the communication source (the platform's echo reference is tied to it; echo
// cancel attached to a plain MIC session does nothing on a Pixel, so the voice's
// own reply is transcribed as a user turn), with echo cancel on and noise
// suppression and gain control explicitly off and verified off.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const kt = readFileSync(resolve(root, 'plugins/native/MicCapture.kt'), 'utf8');

describe('MicCapture echo cancellation', () => {
  it('opens the VOICE_COMMUNICATION source, not MIC', () => {
    expect(kt).toMatch(
      /AudioRecord\(\s*(\/\/.*\n\s*)*MediaRecorder\.AudioSource\.VOICE_COMMUNICATION/,
    );
    expect(kt).not.toMatch(/MediaRecorder\.AudioSource\.MIC\b/);
  });
  it('turns echo cancel on and refuses the call when it cannot', () => {
    expect(kt).toContain('AcousticEchoCanceler.create');
    expect(kt).toContain('could not be turned on');
  });
  it('turns noise suppression and gain control off and fails loudly if they stay on', () => {
    expect(kt).toMatch(/NoiseSuppressor\.create\([^)]*\)\?\.also \{ it\.enabled = false \}/);
    expect(kt).toMatch(/AutomaticGainControl\.create\([^)]*\)\?\.also \{ it\.enabled = false \}/);
    expect(kt).toContain('could not be turned off');
  });
});
