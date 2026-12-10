// The shared hands-free gate (spec/07 § Session modes): Silero speech
// probabilities → the direct-call segmenter → Smart Turn at each pause →
// transcription → isAddressed → a turn or dropped. Barge-in and the
// follow-up window go through it too. Engine-agnostic.

import { describe, expect, test, vi } from 'vitest';
import { HandsFreeGate, type HandsFreeGateDeps } from '../src/audio/hands-free-gate.js';
import { FollowUpWindow } from '../src/audio/follow-up.js';
import { MockVad } from '../src/audio/vad.js';
import type { WhisperBackend } from '../src/audio/whisper.js';

const loud = (): Int16Array => new Int16Array(512).fill(8000);
const quiet = (): Int16Array => new Int16Array(512);

async function speak(gate: HandsFreeGate, speechFrames = 15, silenceFrames = 12): Promise<void> {
  for (let i = 0; i < speechFrames; i++) await gate.feed(loud());
  for (let i = 0; i < silenceFrames; i++) await gate.feed(quiet());
}

function make(
  words: string | Error,
  over: Partial<HandsFreeGateDeps> & { smartTurn?: (call: number) => number | Error } = {},
): {
  gate: HandsFreeGate;
  addressed: ReturnType<typeof vi.fn>;
  unaddressed: ReturnType<typeof vi.fn>;
  onError: ReturnType<typeof vi.fn>;
  transcribe: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  hearing: ReturnType<typeof vi.fn>;
  asked: () => number;
} {
  const { smartTurn = () => 1, ...deps } = over;
  const addressed = vi.fn();
  const unaddressed = vi.fn();
  const onError = vi.fn();
  const interrupt = vi.fn();
  const hearing = vi.fn();
  let calls = 0;
  const transcribe = vi.fn(async () => {
    if (words instanceof Error) throw words;
    return words;
  });
  const gate = new HandsFreeGate({
    vad: new MockVad(),
    transcriber: { transcribe } as unknown as WhisperBackend,
    turnDetector: async () => ({
      probability: async () => {
        const p = smartTurn(++calls);
        if (p instanceof Error) throw p;
        return p;
      },
    }),
    turnComplete: () => undefined,
    vadThreshold: () => undefined,
    minSpeechMs: () => undefined,
    addressWord: () => undefined,
    followUp: new FollowUpWindow({ ms: 0, send: () => undefined }),
    isSpeaking: () => false,
    interrupt,
    hearing,
    addressed,
    unaddressed,
    onError,
    ...deps,
  });
  return {
    gate,
    addressed,
    unaddressed,
    onError,
    transcribe,
    interrupt,
    hearing,
    asked: () => calls,
  };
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
    const { gate, addressed, unaddressed, hearing } = make('  ');
    await speak(gate);
    await gate.close();
    expect(addressed).not.toHaveBeenCalled();
    expect(unaddressed).not.toHaveBeenCalled();
    expect(hearing).toHaveBeenLastCalledWith(false);
  });

  test('no speech means nothing is transcribed or asked of Smart Turn', async () => {
    const { gate, transcribe, asked } = make('patch hello');
    for (let i = 0; i < 100; i++) await gate.feed(quiet());
    await gate.close();
    expect(transcribe).not.toHaveBeenCalled();
    expect(asked()).toBe(0);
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

  test('frames of any size are cut into the 512-sample windows Silero takes', async () => {
    const { gate, addressed } = make('patch hello');
    for (let i = 0; i < 30; i++) await gate.feed(new Int16Array(480).fill(8000));
    for (let i = 0; i < 12; i++) await gate.feed(new Int16Array(480));
    await gate.close();
    expect(addressed).toHaveBeenCalledWith('patch hello');
  });

  describe('end of turn: Smart Turn, as a direct call', () => {
    test('there is no fixed silence: the utterance ends as soon as Smart Turn says it is done', async () => {
      const { gate, addressed, asked } = make('patch hello');
      for (let i = 0; i < 15; i++) await gate.feed(loud());
      // 0.2 s of quiet — far under the 1.8 s the gate used to wait.
      for (let i = 0; i < 7; i++) await gate.feed(quiet());
      await gate.close();
      expect(asked()).toBe(1);
      expect(addressed).toHaveBeenCalledTimes(1);
    });

    test('a pause Smart Turn says is not the end keeps listening; it is asked again at the next pause', async () => {
      const { gate, addressed, transcribe, asked } = make('patch what is running', {
        smartTurn: (call) => (call === 1 ? 0.1 : 0.9),
      });
      for (let i = 0; i < 15; i++) await gate.feed(loud());
      for (let i = 0; i < 20; i++) await gate.feed(quiet());
      expect(transcribe).not.toHaveBeenCalled();
      for (let i = 0; i < 15; i++) await gate.feed(loud());
      for (let i = 0; i < 12; i++) await gate.feed(quiet());
      await gate.close();
      expect(asked()).toBe(2);
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(addressed).toHaveBeenCalledTimes(1);
    });

    test('the account’s threshold decides: under it the speaker has not finished', async () => {
      const low = make('patch hello', { smartTurn: () => 0.6, turnComplete: () => 0.7 });
      await speak(low.gate);
      await low.gate.close();
      expect(low.transcribe).not.toHaveBeenCalled();

      const high = make('patch hello', { smartTurn: () => 0.8, turnComplete: () => 0.7 });
      await speak(high.gate);
      await high.gate.close();
      expect(high.addressed).toHaveBeenCalledWith('patch hello');
    });

    test('Smart Turn’s own default is 0.5 when the account sets none', async () => {
      const { gate, addressed } = make('patch hello', { smartTurn: () => 0.5 });
      await speak(gate);
      await gate.close();
      expect(addressed).toHaveBeenCalled();
    });

    test('a Smart Turn that cannot run is reported, and ends nothing another way', async () => {
      const { gate, addressed, unaddressed, onError, transcribe } = make('patch hello', {
        smartTurn: () => new Error('no smart_turn.onnx'),
      });
      await speak(gate);
      await gate.close();
      expect((onError.mock.calls[0]![0] as Error).message).toBe('no smart_turn.onnx');
      expect(transcribe).not.toHaveBeenCalled();
      expect(addressed).not.toHaveBeenCalled();
      expect(unaddressed).not.toHaveBeenCalled();
    });

    test('Silero’s threshold and minimum speech are the account’s', async () => {
      // Speech of 5 windows (160 ms) is not an utterance at the 250 ms default…
      const short = make('patch hello');
      await speak(short.gate, 5);
      await short.gate.close();
      expect(short.transcribe).not.toHaveBeenCalled();
      // …but is at a 100 ms minimum.
      const set = make('patch hello', { minSpeechMs: () => 100 });
      await speak(set.gate, 5);
      await set.gate.close();
      expect(set.addressed).toHaveBeenCalled();
    });
  });

  describe('barge-in', () => {
    test('speech that starts while Patch is speaking stops its reply, once', async () => {
      const { gate, interrupt } = make('patch stop', { isSpeaking: () => true });
      await speak(gate);
      await gate.close();
      expect(interrupt).toHaveBeenCalledTimes(1);
    });

    test('speech while Patch is quiet interrupts nothing', async () => {
      const { gate, interrupt } = make('patch hello');
      await speak(gate);
      await gate.close();
      expect(interrupt).not.toHaveBeenCalled();
    });

    test('a blip too short to be speech does not cut a reply', async () => {
      const { gate, interrupt } = make('patch hello', { isSpeaking: () => true });
      await speak(gate, 3);
      await gate.close();
      expect(interrupt).not.toHaveBeenCalled();
    });
  });

  describe('hearing you', () => {
    test('is on when Silero confirms speech, and off again if the utterance was not a turn', async () => {
      const { gate, hearing } = make('pass me the tape measure');
      for (let i = 0; i < 15; i++) await gate.feed(loud());
      expect(hearing).toHaveBeenCalledWith(true);
      for (let i = 0; i < 12; i++) await gate.feed(quiet());
      await gate.close();
      expect(hearing.mock.calls.map((c) => c[0])).toEqual([true, false]);
    });

    test('stays on for an addressed turn: the engine takes the state over', async () => {
      const { gate, hearing } = make('patch hello');
      await speak(gate);
      await gate.close();
      expect(hearing.mock.calls.map((c) => c[0])).toEqual([true]);
    });
  });

  describe('follow-up window', () => {
    test('off: speech right after Patch spoke is still dropped without the word', async () => {
      const followUp = new FollowUpWindow({ ms: 0, send: () => undefined });
      const { gate, addressed, unaddressed } = make('yes go ahead', { followUp });
      followUp.setSpeaking(true);
      followUp.setSpeaking(false);
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalledWith('yes go ahead');
      expect(addressed).not.toHaveBeenCalled();
    });

    test('speech within it of Patch speaking is addressed', async () => {
      const followUp = new FollowUpWindow({ ms: 30_000, send: () => undefined });
      const { gate, addressed } = make('yes go ahead', { followUp });
      followUp.setSpeaking(true);
      followUp.setSpeaking(false);
      await speak(gate);
      await gate.close();
      expect(addressed).toHaveBeenCalledWith('yes go ahead');
    });

    test('speech after it has closed is not addressed', async () => {
      let t = 0;
      const followUp = new FollowUpWindow({ ms: 10_000, send: () => undefined, now: () => t });
      const { gate, addressed, unaddressed } = make('yes go ahead', { followUp });
      followUp.setSpeaking(true);
      followUp.setSpeaking(false);
      t = 11_000;
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalled();
      expect(addressed).not.toHaveBeenCalled();
    });

    test('when Patch has not spoken, only the address word addresses', async () => {
      const { gate, unaddressed } = make('yes go ahead', {
        followUp: new FollowUpWindow({ ms: 30_000, send: () => undefined }),
      });
      await speak(gate);
      await gate.close();
      expect(unaddressed).toHaveBeenCalled();
    });
  });
});
