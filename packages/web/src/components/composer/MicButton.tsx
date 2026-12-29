import type { JSX, MouseEvent } from 'react';
import { Mic } from 'lucide-react';
import { useLinkDown } from '@patch/client';
import { chordGlyphs } from '../../lib/dictateChord.js';
import { shortcutTitle } from '../../lib/shortcuts.js';
import { useUiStore } from '../../stores/uiStore.js';
import type { useDictation } from './useDictation.js';

export const ICON_SIZE = 18;

/** The mic in the corner of any box that takes dictation: click toggles, hold talks. */
export function MicButton({
  dictation,
  label,
  testId,
  onMenu,
}: {
  dictation: ReturnType<typeof useDictation>;
  label: string;
  testId: string;
  /** Right-click while the mic is idle. */
  onMenu?(e: MouseEvent): void;
}): JSX.Element {
  const waiting = useLinkDown();
  const dictateChord = useUiStore((s) => s.dictateChord);
  const { micState, noteActive, dictationNeedsSetup } = dictation;
  return (
    <button
      type="button"
      className={`voice-note-btn ${(noteActive && !dictation.noteStarting) || micState === 'recording' || micState === 'transcribing' || (dictation.modeOn && !dictation.modeStarting) ? 'active' : ''}${micState === 'transcribing' ? ' busy' : ''}${dictation.noteStarting || micState === 'starting' || dictation.modeStarting ? ' starting' : ''}`}
      data-testid={testId}
      aria-label={label}
      aria-pressed={noteActive || micState !== 'idle' || dictation.modeOn}
      title={
        dictationNeedsSetup
          ? 'Set up dictation'
          : micState === 'starting' || dictation.noteStarting || dictation.modeStarting
            ? 'Starting the microphone…'
            : micState === 'transcribing'
              ? waiting
                ? 'Waiting for connection'
                : 'Transcribing…'
              : shortcutTitle('Dictate', chordGlyphs(dictateChord))
      }
      // Only the primary button dictates: a right-click opens the mic
      // menu (onContextMenu), and its own mousedown must not also start
      // a hold-to-talk recording.
      onMouseDown={(e) => {
        if (e.button === 0) dictation.onMicDown(e.timeStamp);
      }}
      onMouseUp={(e) => {
        if (e.button === 0) dictation.onMicUp(e.timeStamp);
      }}
      onContextMenu={(e) => {
        if (!onMenu || dictationNeedsSetup || noteActive || micState !== 'idle') {
          e.preventDefault();
          return;
        }
        onMenu(e);
      }}
      onMouseLeave={(e) => {
        if (dictation.holding()) dictation.onMicUp(e.timeStamp);
      }}
      // A read waiting for the link does not hold the mic: a new dictation sets it aside.
      disabled={micState === 'transcribing' && !waiting}
    >
      <Mic size={ICON_SIZE} aria-hidden />
    </button>
  );
}
