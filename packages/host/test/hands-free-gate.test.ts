// The shared hands-free gate (spec/07 § Session modes): VAD utterance →
// transcription → isAddressed → a turn or dropped. Engine-agnostic.

import { describe, expect, test, vi } from 'vitest';
import { HandsFreeGate, type HandsFreeGateDeps } from '../src/audio/hands-free-gate.js';
import { MockVad } from '../src/audio/vad.js';
import type { WhisperBackend } from '../src/audio/whisper.js';

const loud = (): Int16Array => new Int16Array(512).fill(8000);
const quiet = (): Int16Array => new Int16Array(512);

async function speak(gate: HandsFreeGate, speechFrames = 15, silenceFrames = 80): Promise<void> {
  for (let i = 0; i < speechFrames; i++) await gate.feed(loud());
  for (let i = 0; i < silenceFrames; i++) await gate.feed(quiet());
}

function make(
  words: string | Error,
  over: Partial<HandsFreeGateDeps> = {},
): {
  gate: HandsFreeGate;
  addressed: ReturnType<typeof vi.fn>;
  unaddressed: ReturnType<typeof vi.fn>;
  onError: ReturnType<typeof vi.fn>;
  transcribe: ReturnType<typeof vi.fn>;
} {
  const addressed = vi.fn();
  const unaddressed = vi.fn();
  const onError = vi.fn();
  const transcribe = vi.fn(async () => {
    if (words instanceof Error) throw words;
    return words;
  });
  const gate = new HandsFreeGate({
    vad: new MockVad(),
    transcriber: { transcribe } as unknown as WhisperBackend,
    addressWord: () => undefined,
    followUpMs: () => 0,
    isSpeaking: () => false,
    addressed,
    unaddressed,
    onError,
    ...over,
  });
  return { gate, addressed, unaddressed, onError, transcribe };
}

describe('HandsFreeGate', () => {
  test('an utterance opening with the address word is handed on as a turn', async () => {
    const { gate, addressed, unaddressed, transcribe } = make('Hey patch, what is running?');
    await speak(gate);
    await gate.close();
    expect(addressed).toHaveBeenCalledWith('Hey patch, what is running?');
    expect(unaddressed).not.toHaveBeenCalled();
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  test('speech meant for someone else is reported as not sent and goes no further', async () => {
    const { gate, addressed, unaddressed } = make('pass me the tape measure');
    await speak(gate);
    await gate.close();
    expect(unaddressed).toHaveBeenCalledWith('pass me the tape measure');
    expect(addressed).not.toHaveBeenCalled();
  });

  test('the account’s own address word is used', async () => {
    const { gate, addressed } = make('jarvis what time is it', { addressWord: () => 'jarvis' });
    await speak(gate);
    await gate.close();
    expect(addressed).toHaveBeenCalled();
  });

  test('silence and noise that transcribe to nothing are neither a turn nor reported', async () => {
    const { gate, addressed, unaddressed } = make('  ');
    await speak(gate);
    await gate.close();
    expect(addressed).not.toHaveBeenCalled();
    expect(unaddressed).not.toHaveBeenCalled();
  });

  test('no speech means nothing is transcribed', async () => {
    const { gate, transcribe } = make('patch hello');
    for (let i = 0; i < 100; i++) await gate.feed(quiet());
    await gate.close();
    expect(transcribe).not.toHaveBeenCalled();
  });

  test('a pause inside the sentence stays one utterance', async () => {
    const { gate, addressed, transcribe } = make('patch what is running');
    for (let i = 0; i < 15; i++) await gate.feed(loud());
    for (let i = 0; i < 30; i++) await gate.feed(quiet());
    for (let i = 0; i < 15; i++) await gate.feed(loud());
    for (let i = 0; i < 80; i++) await gate.feed(quiet());
    await gate.close();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(addressed).toHaveBeenCalledTimes(1);
  });

  test('a transcription failure is reported, and is neither answer', async () => {
    const { gate, addressed, unaddressed, onError } = make(new Error('stt down'));
    await speak(gate);
    await gate.close();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]![0] as Error).message).toBe('stt down');
    expect(addressed).not.toHaveBeenCalled();
    expect(unaddressed).not.toHaveBeenCalled();
  });

  describe('follow-up window', () => {
    test('off by default: speech right after Patch spoke is still dropped without the word', async () => {
      let speaking = true;
      const { gate, addressed, unaddressed } = make('yes go ahead', {
        isSpeaking: () => speaking,
      });
      await gate.feed(quiet());
      speaking = false;
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalledWith('yes go ahead');
      expect(addressed).not.toHaveBeenCalled();
    });

    test('when set, speech within it of Patch speaking is addressed', async () => {
      let speaking = true;
      const { gate, addressed } = make('yes go ahead', {
        isSpeaking: () => speaking,
        followUpMs: () => 30_000,
      });
      await gate.feed(quiet());
      speaking = false;
      await speak(gate);
      await gate.close();
      expect(addressed).toHaveBeenCalledWith('yes go ahead');
    });

    test('when set, speech after it has closed is not addressed', async () => {
      let t = 0;
      let speaking = true;
      const { gate, addressed, unaddressed } = make('yes go ahead', {
        isSpeaking: () => speaking,
        followUpMs: () => 10_000,
        now: () => t,
      });
      await gate.feed(quiet());
      speaking = false;
      t = 11_000;
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalled();
      expect(addressed).not.toHaveBeenCalled();
    });

    test('when set but Patch has not spoken, only the address word addresses', async () => {
      const { gate, unaddressed } = make('yes go ahead', { followUpMs: () => 30_000 });
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalled();
    });
  });
});
