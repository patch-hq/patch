// The dictation in flight, wherever its words are going (spec/07 § Dictation
// into the composer — When the input is off screen). One at a time: a
// microphone is one microphone. The mobile twin of web's store of the same
// name.
//
// The session OUTLIVES the composer that started it. Navigating away from the
// chat (another screen pushed over it, or the chat closed) does not end the
// recording: the session stays here with its live words and the controls that
// finish or discard it, and the floating pill (components/DictationPill) shows
// it while the input is not on screen. When the words land they go into the
// input they started in — never anywhere else, never nowhere.

import { create } from 'zustand';

export interface DictationTarget {
  /**
   * The composer's draft key: a chat's id, or — on the new-chat screen — the
   * new-chat draft's id.
   */
  key: string;
  /** The words are going into an unsent new-chat draft, not a chat. */
  draft: boolean;
  /** What the words are going into, for the pill: the chat's name. */
  label: string;
}

type DictationPhase = 'listening' | 'transcribing' | 'error';

interface DictationControls {
  /** End the recording and keep the words (they land in the target). */
  stop(): void;
  /** Throw the dictation away. */
  cancel(): void;
  /** Read the recording again after a failure; absent when it cannot be. */
  retry?(): void;
}

interface DictationSession {
  token: number;
  target: DictationTarget;
  phase: DictationPhase;
  /** Live words heard so far; '' until there are some. */
  partial: string;
  error: string | null;
  /** The target is on screen, so the words are already being shown there. */
  targetVisible: boolean;
  /** When the recording began (ms), so an input that takes it over shows its real length. */
  startedAt: number;
  controls: DictationControls;
}

interface DictationSessionStore {
  session: DictationSession | null;
  /** Start a session; replaces any ended one. Returns its token. */
  begin(target: DictationTarget, controls: DictationControls): number;
  setPartial(token: number, text: string): void;
  setPhase(token: number, phase: DictationPhase, error?: string): void;
  setVisible(token: number, visible: boolean): void;
  setControls(token: number, controls: DictationControls): void;
  /** Move a running session's words to another input. */
  retarget(token: number, target: DictationTarget): void;
  /** The input for `key` came into view or left it. */
  setTargetVisible(key: string, visible: boolean): void;
  end(token: number): void;
  /** Test seam. */
  _reset(): void;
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
        phase: 'listening',
        partial: '',
        error: null,
        targetVisible: true,
        startedAt: Date.now(),
        controls,
      },
    });
    return token;
  },
  setPartial: (token, partial) => set((s) => patch(s, token, { partial })),
  setPhase: (token, phase, error) =>
    set((s) => patch(s, token, { phase, error: phase === 'error' ? (error ?? null) : null })),
  setVisible: (token, targetVisible) => set((s) => patch(s, token, { targetVisible })),
  setControls: (token, controls) => set((s) => patch(s, token, { controls })),
  retarget: (token, target) => set((s) => patch(s, token, { target })),
  setTargetVisible: (key, targetVisible) =>
    set((s) =>
      s.session !== null && s.session.target.key === key
        ? { session: { ...s.session, targetVisible } }
        : {},
    ),
  end: (token) => set((s) => (s.session?.token === token ? { session: null } : {})),
  _reset: () => set({ session: null }),
}));

/**
 * A chat was created from the new-chat draft `draftId` (a send, a call): a
 * dictation running into that draft now goes into the created chat's input. A
 * dictation into a different input is left alone.
 */
export function adoptNewChatDictation(draftId: string, chatId: string, label: string): void {
  const st = useDictationSessionStore.getState();
  const s = st.session;
  if (!s || !s.target.draft || s.target.key !== draftId) return;
  st.retarget(s.token, { key: chatId, draft: false, label });
  st.setVisible(s.token, false);
}
