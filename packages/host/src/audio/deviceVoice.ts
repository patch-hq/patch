// A shared voice device or screen (spec/16 § Who is speaking).
//
// Anyone near it can speak, so a speaker is a guest unless recognised by voice,
// or unless the owner chose to trust everyone at this device. {@link SpeakerGate}
// makes that judgement, once, for every voice engine. Enforcement is not left to
// the prompt: what a speaker may not do is refused here in code.

import {
  identifyVoice,
  voicePersonPrompt,
  type RecentVoice,
  type SpeakerStamp,
  type VoiceProfile,
  type VoiceProfileAccess,
} from '@patch/wire';
import { prompts, type PromptStore } from '../promptStore.js';
import { MIN_VOICEPRINT_SECONDS, type RecentVoices } from './speakerId.js';

export interface DeviceVoiceDeps {
  /** Whether the owner chose to trust everyone who speaks to this surface. */
  trusted: (surfaceId: string) => boolean;
  /** The account's voice profiles. */
  profiles: () => readonly VoiceProfile[];
  /** What the voice is told about anyone not recognised (`voice.guest`). */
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

/** What a guest may still ask for: nothing of the owner's is read or changed. */
const GUEST_TOOLS: ReadonlySet<string> = new Set([
  'end_call',
  'set_timer',
  'list_timers',
  'update_timer',
  'cancel_timer',
]);
/** A household member may also ask the agent for things. */
const HOUSEHOLD_TOOLS: ReadonlySet<string> = new Set([
  ...GUEST_TOOLS,
  'pass_to_agent',
  'check_status',
]);

/** Whether someone with this access may be given, and may run, a voice tool. */
export function mayUseTool(role: VoiceProfileAccess, tool: string): boolean {
  if (role === 'owner') return true;
  return (role === 'household' ? HOUSEHOLD_TOOLS : GUEST_TOOLS).has(tool);
}

/** How someone at a shared device can be let do more, for the voice to say. */
export const SPEAKER_SETUP_HINT =
  'The owner can change this in Patch under Settings, Voice calls: by setting up their voice, or by trusting everyone who speaks to this device.';
/** The answer to a request made in too few words to tell who made it. */
const TOO_SHORT_TO_TELL =
  'Refused: that was too short to tell who is speaking. Ask them to say it again as a full sentence.';
/** The answer to a tool call that no words on the call led to. */
export const NOBODY_ASKED = 'Not done: nobody on the call asked for this. Ask the user first.';

type Log = (event: string, fields?: Record<string, unknown>, level?: 'info' | 'warn') => void;

/** What a session judges with when nothing is known about its shared device: everyone is a guest. */
export const UNKNOWN_DEVICE: DeviceVoiceDeps = {
  trusted: () => false,
  profiles: () => [],
  guestPrompt: () => prompts.text('voice.guest'),
};

/**
 * Who a session takes the speaker to be, and what that lets them do. Built for
 * every session: `device` is what a shared one is judged with, and a person's
 * own phone or computer has none, so whoever speaks there is the owner.
 */
export class SpeakerGate {
  private who: VoiceProfile | null = null;
  /** Whether the latest utterance was long enough to say it was `who`. */
  private sure = false;
  /** Settled at session start: take a voiceprint of each utterance before acting on it. */
  readonly recognising: boolean;

  constructor(
    readonly device: DeviceVoiceDeps | undefined,
    private readonly surfaceId: string,
    private readonly log: Log = () => {},
  ) {
    this.recognising = recognisesSpeakers(device) && device?.embed !== undefined;
  }

  /** The gate of a session nothing wired one for: a voice device's is all guests, never the owner. */
  static unwired(surfaceKind: string, surfaceId: string): SpeakerGate {
    return new SpeakerGate(surfaceKind === 'device' ? UNKNOWN_DEVICE : undefined, surfaceId);
  }

  /** The person recognised (null: nobody). */
  get speaker(): VoiceProfile | null {
    return this.who;
  }

  private get trusted(): boolean {
    return this.device!.trusted(this.surfaceId);
  }

  /** The access the session stands at: what its instructions, tools and pushes are chosen by. */
  get role(): VoiceProfileAccess {
    if (!this.device) return 'owner';
    if (this.who) return this.who.access;
    return this.trusted ? 'owner' : 'guest';
  }

  /**
   * The access whoever just spoke has: what a tool call or a spoken yes is
   * judged by. An utterance too short to tell is nobody's, whoever spoke before it.
   */
  get acting(): VoiceProfileAccess {
    if (!this.device) return 'owner';
    if (this.who && this.sure) return this.who.access;
    return this.trusted ? this.role : 'guest';
  }

  /**
   * Who a reply's tool call is judged as: whoever it was asked for, or whoever spoke last when
   * they may do less. A call arrives after its reply was asked for, and someone else may have
   * spoken meanwhile. Undefined on a person's own device.
   */
  judge(asked?: SpeakerStamp): SpeakerStamp | undefined {
    const now = this.stamp();
    return now && asked ? lowerStamp(asked, now) : now;
  }

  /** Why `tool` may not be run for this reply; null when it may. */
  refusal(tool: string, asked?: SpeakerStamp): string | null {
    if (mayUseTool(this.judge(asked)?.role ?? 'owner', tool)) return null;
    if (mayUseTool(asked?.role ?? 'owner', tool) && mayUseTool(this.role, tool))
      return TOO_SHORT_TO_TELL;
    return `${prompts.text('voice.speaker.handoff-refused')} ${SPEAKER_SETUP_HINT}`;
  }

  /** Who spoke, for the record of a turn. Undefined on a person's own device. */
  stamp(): SpeakerStamp | undefined {
    if (!this.device) return undefined;
    const known = this.who !== null && this.sure ? this.who : null;
    return {
      role: this.acting,
      ...(known ? { name: known.name } : {}),
      by: known ? 'voiceprint' : this.trusted ? 'trusted-device' : 'none',
    };
  }

  /** What the instructions add about who is speaking. */
  instruction(): string[] {
    if (!this.device) return [];
    const guestPrompt = this.device.guestPrompt();
    if (this.who) return [speakerInstruction(this.who, guestPrompt)];
    if (this.trusted) return [];
    return [`${speakerInstruction(null, guestPrompt)}\n\n${SPEAKER_SETUP_HINT}`];
  }

  /**
   * An utterance of 16 kHz speech ended: keep its voiceprint for enrolment and,
   * when recognising, settle who spoke. Returns the recent-voice entry's id.
   */
  async identify(pcm: Int16Array, words?: () => string | undefined): Promise<string | undefined> {
    const device = this.device;
    this.sure = false;
    const seconds = pcm.length / 16000;
    // Too short to tell ("yes", "thanks"): the session stands where it was, but acts for nobody.
    if (seconds < MIN_VOICEPRINT_SECONDS || !device?.embed) return undefined;
    try {
      const voiceprint = await device.embed(pcm);
      const match = identifyVoice(voiceprint, device.profiles(), device.threshold?.());
      const recentId = device.recent?.add({
        at: Date.now(),
        text: words?.() ?? '',
        seconds: Number(seconds.toFixed(1)),
        voiceprint: voiceprint.map((x) => Math.round(x * 1e5) / 1e5),
        ...(match.profile ? { matchedProfileId: match.profile.id } : {}),
        score: Number(match.score.toFixed(3)),
      });
      this.log('voice heard', {
        seconds: Number(seconds.toFixed(1)),
        speaker: match.profile?.name ?? null,
        score: Number(match.score.toFixed(3)),
      });
      if (this.recognising) {
        this.who = match.profile;
        this.sure = true;
      }
      return recentId;
    } catch (err) {
      // Nobody is recognised: the previous speaker's access does not carry over to these words.
      this.who = null;
      this.log('voiceprint failed', { err: (err as Error).message }, 'warn');
      return undefined;
    }
  }
}

const ACCESS_RANK: Record<VoiceProfileAccess, number> = { guest: 0, household: 1, owner: 2 };

/** The one that may do less; `first` when they may do the same. */
export function lowerStamp(first: SpeakerStamp, second: SpeakerStamp): SpeakerStamp {
  return ACCESS_RANK[second.role] < ACCESS_RANK[first.role] ? second : first;
}

/** What a hand-off's request is prefixed with, so the agent knows who asked. */
export function handoffSpeakerLine(
  profile: Pick<VoiceProfile, 'name' | 'access'>,
  store: PromptStore = prompts,
): string {
  const role = store.text(
    profile.access === 'owner' ? 'voice.speaker.role-owner' : 'voice.speaker.role-household',
  );
  return store.render('voice.speaker.handoff-line', { name: profile.name, role });
}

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
