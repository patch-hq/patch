import { useRef, type JSX } from 'react';
import { Mic } from 'lucide-react';
import { useVoiceStore } from '../../stores/voiceStore.js';
import { startVoiceNote, sendVoiceNote, promoteNoteToToggle } from '../../lib/voiceController.js';

// Press-and-hold records a push-to-talk note that sends on release; a tap shorter
// than this promotes it to a sustained toggle session, which a second tap sends
// (spec/07 ## Voice-input modes — mode 1).
const TAP_MS = 250;

/** Records a voice note aimed at `chatId` without opening the chat. */
export function VoiceNoteButton({ chatId }: { chatId: string }): JSX.Element {
  const pressAt = useRef<number | null>(null);
  return (
    <button
      type="button"
      className="mic-btn"
      title="Voice note"
      aria-label="voice note"
      data-testid={`row-mic-${chatId}`}
      onMouseDown={(e) => {
        // A right-click is a request for the row's context menu, not a recording.
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const note = useVoiceStore.getState().note;
        if (note && note.chatId === chatId && note.gesture === 'toggle') {
          sendVoiceNote();
          pressAt.current = null;
          return;
        }
        pressAt.current = Date.now();
        void startVoiceNote(chatId, 'ptt');
      }}
      onMouseUp={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const started = pressAt.current;
        pressAt.current = null;
        if (started === null) return;
        const note = useVoiceStore.getState().note;
        if (!note || note.gesture !== 'ptt') return;
        if (Date.now() - started < TAP_MS) promoteNoteToToggle();
        else sendVoiceNote();
      }}
      onMouseLeave={() => {
        // Leaving while held commits a hold as a send and a short press as a tap.
        const started = pressAt.current;
        if (started === null) return;
        pressAt.current = null;
        const note = useVoiceStore.getState().note;
        if (!note || note.gesture !== 'ptt') return;
        if (Date.now() - started >= TAP_MS) sendVoiceNote();
        else promoteNoteToToggle();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <Mic size={14} aria-hidden />
    </button>
  );
}
