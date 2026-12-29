import type { JSX } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { useTranscriptScroll } from './useTranscriptScroll.js';

/**
 * The scroll rail (dated stops, shown after a long upward burst) and the arrow back to the newest message, or to the
 * oldest card waiting while that is out of view.
 */
export function ScrollControls({
  scroll,
  request,
}: {
  scroll: ReturnType<typeof useTranscriptScroll>;
  /** What the chat is parked on, named on the button while it is out of view (`needsYouWords`). */
  request: string | null;
}): JSX.Element {
  const {
    showScrollUp,
    showScrollDown,
    railPoints,
    callOn,
    railHoverRef,
    armRailHide,
    railJump,
    followBottom,
    waitingAt,
    goToWaiting,
  } = scroll;
  const toWaiting = waitingAt === 'above' || waitingAt === 'below';
  const words = waitingAt === 'inView' ? null : request;
  const goes = toWaiting ? 'Go to what is waiting' : 'Scroll to latest message';
  const label = words ? `${words}. ${goes}` : goes;
  const Chevron = waitingAt === 'above' ? ChevronUp : ChevronDown;
  return (
    <>
      {showScrollUp && railPoints.length > 0 ? (
        <div className="scroll-down-anchor scroll-up-anchor">
          <nav
            className="scroll-rail"
            data-testid="scroll-rail"
            aria-label="Jump through the chat"
            onPointerEnter={() => {
              railHoverRef.current = true;
            }}
            onPointerLeave={() => {
              railHoverRef.current = false;
              armRailHide();
            }}
          >
            <button
              type="button"
              className="scroll-rail-top"
              data-testid="scroll-to-top"
              aria-label="Scroll to first message"
              title="Scroll to first message"
              onClick={() => railJump(railPoints[0]?.seq, true)}
            >
              <ChevronUp size={16} aria-hidden="true" />
            </button>
            {railPoints.map((m, idx) => (
              <button
                key={m.seq}
                type="button"
                className="scroll-rail-stop"
                data-testid="scroll-rail-stop"
                aria-label={idx === 0 ? `First message, ${m.label}` : `Jump to ${m.label}`}
                onClick={() => railJump(m.seq, idx === 0)}
              >
                <span className="scroll-rail-label">{m.label}</span>
                <span className="scroll-rail-dot" aria-hidden="true" />
              </button>
            ))}
          </nav>
        </div>
      ) : null}
      {showScrollDown || toWaiting ? (
        <div className="scroll-down-anchor">
          <button
            type="button"
            className="scroll-down-btn"
            data-testid="scroll-to-bottom"
            aria-label={label}
            title={label}
            onClick={toWaiting ? goToWaiting : followBottom}
          >
            <Chevron size={18} aria-hidden="true" />
            {words ? (
              <span className="scroll-down-new" data-testid="scroll-down-request">
                {words}
              </span>
            ) : callOn ? (
              <span className="scroll-down-new">new</span>
            ) : null}
          </button>
        </div>
      ) : null}
    </>
  );
}
