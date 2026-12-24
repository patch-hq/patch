// The dictation in flight, wherever its words are going (spec/07 § Dictation
// into the composer — When the input is off screen). One at a time: a
// microphone is one microphone.
//
// The session OUTLIVES the thing that started it. A composer or a Pad pane
// that unmounts mid-dictation (the user went to another page) does not end the
// recording; the session stays here, with its live words and the controls that
// finish or discard it, and the floating pop-up (components/DictationPopup)
// shows it while the target is not on screen. When the words land they go to
// the target they started in — never anywhere else, never nowhere.

import { create } from 'zustand';

export interface DictationTarget {
  kind: 'composer' | 'pad';
  /** The chat id (composer) or Pad id. */
  id: string;
  /** What the words are going into, for the pop-up: the chat's or Pad's name. */
  label: string;
  /**
   * Set while the words are going into an unsent new-chat draft (`id` is then
   * 'new'). If a chat is created from the draft the target is moved to that
   * chat (`adoptNewChatDictation`); otherwise the words stay in the draft.
   */
  draftId?: string;
}

/** The key a composer registers under for this target: the draft, else the chat. */
export function composerTargetKey(t: { id: string; draftId?: string }): string {
  return t.draftId ?? t.id;
}

/** `starting`: the mic is being opened and no sound has arrived yet, so do not talk. `listening`: the first audio frame is in. */
export type DictationPhase = 'starting' | 'listening' | 'transcribing' | 'error';

export interface DictationControls {
  /** End the recording and keep the words (they land in the target). */
  stop(): void;
  /** Throw the dictation away. */
  cancel(): void;
  /** Read the recording again after a failure; absent when it cannot be. */
  retry?(): void;
  /** Let go of a recording that is waiting to be read, keeping its audio on the device for a later take-up. */
  aside?(): void;
}

export interface DictationSession {
  token: number;
  target: DictationTarget;
  phase: DictationPhase;
  /** Live words heard so far; '' until there are some. */
  partial: string;
  error: string | null;
  startedAt: number;
  /** The target is on screen, so the words are already being shown there. */
  targetVisible: boolean;
  controls: DictationControls;
}

interface DictationSessionStore {
  session: DictationSession | null;
  /** Start a session; replaces any ended one. Returns its token. */
  begin(target: DictationTarget, controls: DictationControls): number;
  setPartial(token: number, text: string): void;
  setPhase(token: number, phase: DictationPhase, error?: string): void;
  setVisible(token: number, visible: boolean): void;
  /** Move a running session's words to another input. */
  retarget(token: number, target: DictationTarget): void;
  /** The input of the session targeting (kind, key) came into view or left it. */
  setTargetVisible(kind: DictationTarget['kind'], key: string, visible: boolean): void;
  setControls(token: number, controls: DictationControls): void;
  end(token: number): void;
}

let nextToken = 1;

function patch(
  s: DictationSessionStore,
  token: number,
  change: Partial<DictationSession>,
): Partial<DictationSessionStore> {
  return s.session?.token === token ? { session: { ...s.session, ...change } } : {};
}

export const useDictationSessionStore = create<DictationSessionStore>((set) => ({
  session: null,
  begin(target, controls) {
    const token = nextToken++;
    set({
      session: {
        token,
        target,
        phase: 'starting',
        partial: '',
        error: null,
        startedAt: Date.now(),
        targetVisible: true,
        controls,
      },
    });
    return token;
  },
  setPartial: (token, partial) => set((s) => patch(s, token, { partial })),
  setPhase: (token, phase, error) =>
    set((s) => patch(s, token, { phase, error: phase === 'error' ? (error ?? null) : null })),
  setVisible: (token, targetVisible) => set((s) => patch(s, token, { targetVisible })),
  retarget: (token, target) => set((s) => patch(s, token, { target })),
  setTargetVisible: (kind, key, targetVisible) =>
    set((s) =>
      s.session !== null &&
      s.session.target.kind === kind &&
      composerTargetKey(s.session.target) === key
        ? { session: { ...s.session, targetVisible } }
        : {},
    ),
  setControls: (token, controls) => set((s) => patch(s, token, { controls })),
  end: (token) => set((s) => (s.session?.token === token ? { session: null } : {})),
}));

/**
 * The dictate chord pressed while a dictation is running somewhere the chord's
 * own composer cannot reach (a Pad's note, or a composer that has been left):
 * it ends that one rather than starting a second recording. True when it did.
 */
export function stopForeignDictation(): boolean {
  const s = useDictationSessionStore.getState().session;
  if (!s || (s.phase !== 'listening' && s.phase !== 'starting')) return false;
  if (s.target.kind === 'composer' && s.targetVisible) return false;
  s.controls.stop();
  return true;
}

/**
 * A chat was created from the new-chat draft `draftId` (a send, a call, an
 * attachment): a dictation running into that draft now goes into the created
 * chat's input. A dictation into a different input is left alone. The chat's
 * own composer marks the target visible once it is on screen.
 */
export function adoptNewChatDictation(draftId: string, chatId: string, label: string): void {
  const st = useDictationSessionStore.getState();
  const s = st.session;
  if (!s || s.target.kind !== 'composer' || s.target.draftId !== draftId) return;
  st.retarget(s.token, { kind: 'composer', id: chatId, label });
  st.setVisible(s.token, false);
}

/** `onTarget` hears each move of the running session `token` to another input, until the returned stop is called. */
export function followRetargets(
  token: number,
  onTarget: (target: DictationTarget) => void,
): () => void {
  let last = useDictationSessionStore.getState().session?.target;
  return useDictationSessionStore.subscribe((st) => {
    const now = st.session?.token === token ? st.session.target : undefined;
    if (now && now !== last) {
      last = now;
      onTarget(now);
    }
  });
}
