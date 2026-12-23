// Who is speaking on an OpenAI Realtime call (spec/16 § Who is speaking): each
// utterance is cut out of the mic tape for its voiceprint, and on a call that
// recognises speakers the reply waits until we know who spoke, because the
// instructions and tools change with the speaker.

import type { SpeakerStamp, VoiceProfile } from '@patch/wire';
import { handoffSpeakerLine, MicTape, type SpeakerGate } from './deviceVoice.js';

export class SpeakerRecognition {
  /** The microphone, kept so each utterance can be cut out for its voiceprint. */
  private readonly tape?: MicTape;
  private speechStartMs = 0;
  /** Recent-voice entry per conversation item, filled with the words once they land. */
  private readonly recentByItem = new Map<string, string>();
  /** Words that landed before their utterance's voiceprint did. */
  private readonly wordsByItem = new Map<string, string>();
  /** Utterances whose voiceprint is still being taken. */
  private readonly embedding = new Map<string, Promise<void>>();

  constructor(private readonly who: SpeakerGate) {
    if (who.device?.embed !== undefined) this.tape = new MicTape();
  }

  /** Whether the reply waits until we know who spoke. */
  get gate(): boolean {
    return this.who.recognising;
  }

  /** Load the speaker model now, so the first utterance does not wait for it. */
  warm(): void {
    this.who.device?.warm?.();
  }

  heard(pcm: Int16Array): void {
    this.tape?.push(pcm);
  }

  speechStarted(atMs: number): void {
    this.speechStartMs = atMs;
  }

  /** A hand-off from someone recognised says who asked. */
  handoffRequest(request: string, asked?: SpeakerStamp): string | null {
    const speaker = this.who.judge(asked);
    if (!this.gate || speaker?.name === undefined) return null;
    return handoffSpeakerLine({ name: speaker.name, access: speaker.role }) + request;
  }

  /** The words of an utterance, as the chat shows them. */
  label(text: string): string {
    return this.gate ? `${this.who.speaker?.name ?? 'Unrecognised voice'}: ${text}` : text;
  }

  /** The words are in and the utterance's voiceprint may not be: wait for it, when it is being taken. */
  pending(itemId: string): Promise<void> | undefined {
    return this.gate ? this.embedding.get(itemId) : undefined;
  }

  /**
   * An utterance ended (the provider's VAD). Take its voiceprint, keep it for
   * enrolment, and, when recognising speakers, settle who spoke (`onSpeaker`)
   * before `then` asks for the reply.
   */
  utteranceEnded(
    itemId: string,
    endMs: number,
    onSpeaker: (speaker: VoiceProfile | null) => void,
    then: () => void,
  ): void {
    if (!this.tape) return;
    const done = this.take(itemId, endMs, onSpeaker, then).finally(() =>
      this.embedding.delete(itemId),
    );
    this.embedding.set(itemId, done);
  }

  private async take(
    itemId: string,
    endMs: number,
    onSpeaker: (speaker: VoiceProfile | null) => void,
    then: () => void,
  ): Promise<void> {
    await this.identify(itemId, endMs, onSpeaker);
    then();
  }

  private async identify(
    itemId: string,
    endMs: number,
    onSpeaker: (speaker: VoiceProfile | null) => void,
  ): Promise<void> {
    const before = this.who.speaker?.id ?? null;
    const recentId = await this.who.identify(this.tape!.slice(this.speechStartMs, endMs), () =>
      this.wordsByItem.get(itemId),
    );
    if (recentId !== undefined && !this.wordsByItem.has(itemId)) {
      this.recentByItem.set(itemId, recentId);
    }
    this.wordsByItem.delete(itemId);
    if ((this.who.speaker?.id ?? null) !== before) onSpeaker(this.who.speaker);
  }

  /** What the user said, once known: it goes with the voiceprint taken for it, whichever landed first. */
  words(itemId: string, text: string): void {
    const recentId = this.recentByItem.get(itemId);
    if (recentId !== undefined) {
      this.recentByItem.delete(itemId);
      this.who.device?.recent?.setText(recentId, text);
    } else if (this.tape) {
      this.wordsByItem.set(itemId, text);
    }
  }
}
