// Who is speaking on an OpenAI Realtime call (spec/16 § Who is speaking): each
// utterance is cut out of the mic tape for its voiceprint, and on a call that
// recognises speakers the reply waits until we know who spoke, because the
// instructions and tools change with the speaker.

import { identifyVoice, type VoiceProfile } from '@patch/wire';
import type { VoiceHandoff } from '@patch/wire/audio';
import {
  handoffSpeakerLine,
  mayHearHistory,
  mayUseAgent,
  MicTape,
  recognisesSpeakers,
  speakerInstruction,
  type DeviceVoiceDeps,
} from './deviceVoice.js';
import { MIN_VOICEPRINT_SECONDS } from './speakerId.js';

type Log = (event: string, fields?: Record<string, unknown>, level?: 'info' | 'warn') => void;

export class SpeakerRecognition {
  /** Settled at session start: recognise speakers, and answer only once we know who it was. */
  readonly gate: boolean;
  private who: VoiceProfile | null = null;
  /** The microphone, kept so each utterance can be cut out for its voiceprint. */
  private readonly tape?: MicTape;
  private speechStartMs = 0;
  /** Recent-voice entry per conversation item, filled with the words once they land. */
  private readonly recentByItem = new Map<string, string>();
  /** Words that landed before their utterance's voiceprint did. */
  private readonly wordsByItem = new Map<string, string>();
  /** Utterances whose voiceprint is still being taken. */
  private readonly embedding = new Map<string, Promise<void>>();

  constructor(
    private readonly device: DeviceVoiceDeps | undefined,
    private readonly log: Log,
  ) {
    this.gate = recognisesSpeakers(device) && device?.embed !== undefined;
    if (device?.embed !== undefined) this.tape = new MicTape();
  }

  /** Who this session takes the speaker to be (null: nobody recognised). */
  get speaker(): VoiceProfile | null {
    return this.who;
  }

  /** Load the speaker model now, so the first utterance does not wait for it. */
  warm(): void {
    this.device?.warm?.();
  }

  heard(pcm: Int16Array): void {
    this.tape?.push(pcm);
  }

  speechStarted(atMs: number): void {
    this.speechStartMs = atMs;
  }

  /** The hand-off mode in force: someone who may not use the agent gets none. */
  effectiveHandoff(handoff: VoiceHandoff): VoiceHandoff {
    return this.gate && !mayUseAgent(this.who) ? 'never' : handoff;
  }

  /** Whether the chat's history (start context, look-back, switch chat, pushes) may reach this speaker. */
  historyAllowed(): boolean {
    return !this.gate || mayHearHistory(this.who);
  }

  /** What the instructions add about who is speaking. */
  instruction(): string[] {
    return this.gate ? [speakerInstruction(this.who, this.device!.guestPrompt())] : [];
  }

  /** A hand-off from someone who may not use the agent is refused here, not left to the model. */
  refusesHandoff(): boolean {
    return this.gate && !mayUseAgent(this.who);
  }

  /** A hand-off from someone recognised says who asked. */
  handoffRequest(request: string): string | null {
    return this.gate && this.who !== null ? handoffSpeakerLine(this.who) + request : null;
  }

  /** The words of an utterance, as the chat shows them. */
  label(text: string): string {
    return this.gate ? `${this.who?.name ?? 'Unrecognised voice'}: ${text}` : text;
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
    const device = this.device!;
    const pcm = this.tape!.slice(this.speechStartMs, endMs);
    const seconds = pcm.length / 16000;
    // Too short to tell ("yes", "thanks"): the previous speaker stands.
    if (seconds < MIN_VOICEPRINT_SECONDS || !device.embed) return;
    try {
      const voiceprint = await device.embed(pcm);
      const match = identifyVoice(voiceprint, device.profiles(), device.threshold?.());
      const words = this.wordsByItem.get(itemId);
      this.wordsByItem.delete(itemId);
      const recentId = device.recent?.add({
        at: Date.now(),
        text: words ?? '',
        seconds: Number(seconds.toFixed(1)),
        voiceprint: voiceprint.map((x) => Math.round(x * 1e5) / 1e5),
        ...(match.profile ? { matchedProfileId: match.profile.id } : {}),
        score: Number(match.score.toFixed(3)),
      });
      if (recentId !== undefined && words === undefined) this.recentByItem.set(itemId, recentId);
      this.log('voice heard', {
        seconds: Number(seconds.toFixed(1)),
        speaker: match.profile?.name ?? null,
        score: Number(match.score.toFixed(3)),
      });
      if (this.gate) this.set(match.profile, onSpeaker);
    } catch (err) {
      // The previous speaker stands; the reply still goes out.
      this.log('voiceprint failed', { err: (err as Error).message }, 'warn');
    }
  }

  private set(next: VoiceProfile | null, onSpeaker: (speaker: VoiceProfile | null) => void): void {
    if ((next?.id ?? null) === (this.who?.id ?? null)) return;
    this.who = next;
    onSpeaker(next);
  }

  /** What the user said, once known: it goes with the voiceprint taken for it, whichever landed first. */
  words(itemId: string, text: string): void {
    const recentId = this.recentByItem.get(itemId);
    if (recentId !== undefined) {
      this.recentByItem.delete(itemId);
      this.device?.recent?.setText(recentId, text);
    } else if (this.tape) {
      this.wordsByItem.set(itemId, text);
    }
  }
}
