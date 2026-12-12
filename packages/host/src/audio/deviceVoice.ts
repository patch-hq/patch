// A voice device's session (spec/16 § Who is speaking).
//
// A device sits in a room: once the account has enrolled voice profiles, the
// voice is told who is speaking and what that
// person may have. Enforcement is not left to the prompt: someone Patch does
// not recognise gets no chat history and no hand-off to the agent, decided
// here in code.

import {
  PROMPT_CATALOGUE,
  voicePersonPrompt,
  type RecentVoice,
  type VoiceProfile,
} from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
import type { RecentVoices } from './speakerId.js';

export interface DeviceVoiceDeps {
  /** The account's voice profiles. */
  profiles: () => readonly VoiceProfile[];
  /** What the voice is told about anyone not recognised (`voiceGuestPrompt`). */
  guestPrompt: () => string;
  /** How sure a match must be (`voiceMatchThreshold`). Absent: the default. */
  threshold?: () => number;
  /** Voiceprint of 16 kHz speech. Absent when this host cannot compute them. */
  embed?: (pcm: Int16Array) => Promise<number[]>;
  /** Where heard voices are kept for enrolment. */
  recent?: RecentVoices;
  /** Load the speaker model ahead of the first utterance. */
  warm?: () => void;
}

/** Whether a session should recognise speakers: some profile has a voiceprint to match. */
export function recognisesSpeakers(device: DeviceVoiceDeps | undefined): boolean {
  return device !== undefined && device.profiles().some((p) => p.voiceprint !== undefined);
}

/** The person's own prompt, or the default for their access level; a speaker not recognised is a guest. */
export function personPrompt(profile: VoiceProfile | null, guestPrompt: string): string {
  return profile === null ? guestPrompt : voicePersonPrompt(profile, guestPrompt);
}

/** Who the voice is talking to, for its instructions: what their access allows, then their prompt. */
export function speakerInstruction(
  profile: VoiceProfile | null,
  guestPrompt: string,
  store: PromptStore = prompts,
): string {
  // What each access level means to the voice: decided by the host, whatever the person's prompt says.
  return `${store.text(`voice.speaker.${profile?.access ?? 'guest'}`)}\n\n${personPrompt(profile, guestPrompt)}`;
}

/** The account's owner for a call on an app, where whoever speaks is signed in as them. */
export function ownerProfile(profiles: readonly VoiceProfile[]): VoiceProfile | null {
  return profiles.find((p) => p.access === 'owner') ?? null;
}

/** What an app call's voice is told about its speaker: the owner's prompt, nothing when no owner is enrolled. */
export function appSpeakerInstruction(
  profiles: readonly VoiceProfile[],
  guestPrompt: string,
): string {
  const owner = ownerProfile(profiles);
  return owner === null ? '' : voicePersonPrompt(owner, guestPrompt);
}

/** Whether this speaker may be told the chat's history and hand work to the agent. */
export function mayUseAgent(profile: VoiceProfile | null): boolean {
  return profile !== null && profile.access !== 'guest';
}

/** Whether this speaker may hear the chat's history. */
export function mayHearHistory(profile: VoiceProfile | null): boolean {
  return profile !== null && profile.access === 'owner';
}

/** What a hand-off's request is prefixed with, so the agent knows who asked. */
export function handoffSpeakerLine(profile: VoiceProfile, store: PromptStore = prompts): string {
  const role = store.text(
    profile.access === 'owner' ? 'voice.speaker.role-owner' : 'voice.speaker.role-household',
  );
  return store.render('voice.speaker.handoff-line', { name: profile.name, role });
}

/** The answer a hand-off gets when the speaker may not use the agent. Decided here, never asked of the agent. */
export const HANDOFF_REFUSED = PROMPT_CATALOGUE.get('voice.speaker.handoff-refused').default;

/**
 * The last stretch of a session's microphone, so an utterance the provider's
 * VAD marked by milliseconds since the session's audio began can be cut out
 * for its voiceprint.
 */
export class MicTape {
  private readonly buf: Int16Array;
  /** Samples written since the start. */
  private written = 0;

  constructor(seconds = 30) {
    this.buf = new Int16Array(seconds * 16000);
  }

  push(pcm: Int16Array): void {
    for (let i = 0; i < pcm.length; i++) {
      this.buf[(this.written + i) % this.buf.length] = pcm[i]!;
    }
    this.written += pcm.length;
  }

  /** Samples between two offsets in ms; clipped to what is still on the tape. */
  slice(startMs: number, endMs: number): Int16Array {
    const from = Math.max(Math.floor(startMs * 16), this.written - this.buf.length, 0);
    const to = Math.min(Math.floor(endMs * 16), this.written);
    if (to <= from) return new Int16Array(0);
    const out = new Int16Array(to - from);
    for (let i = 0; i < out.length; i++) out[i] = this.buf[(from + i) % this.buf.length]!;
    return out;
  }
}

export type { RecentVoice };
