// The dictate chord inside a Pad: the Pad's own note box takes the words, the
// chord toggles that box's mic (public/editor.js). Each mounted PadPane
// registers a toggle here so AppShell can reach the Pad on screen.

export type PadMicResult = 'started' | 'stopped' | 'no-box';

export interface PadMic {
  /** True when keyboard focus is inside this Pad's frame. */
  hasFocus(): boolean;
  /** Toggle dictation into the Pad's open note box. */
  toggle(): Promise<PadMicResult>;
}

const pads = new Map<string, PadMic>();

export function registerPadMic(padId: string, mic: PadMic): () => void {
  pads.set(padId, mic);
  return () => {
    if (pads.get(padId) === mic) pads.delete(padId);
  };
}

/** The Pad the chord belongs to: only the one holding keyboard focus. A Pad merely open on screen does not take it. */
export function activePadMic(): PadMic | null {
  return [...pads.values()].find((p) => p.hasFocus()) ?? null;
}
