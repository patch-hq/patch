// The app's ONE model control (spec/14 § Model selector): the new-chat setup
// row picks the model a chat STARTS on, the chat header's crumb changes the
// model a live chat runs on from its next turn (spec/04 § Model). Same question,
// so the same control — a second pill would drift in styling, error reporting
// and which host's catalogue it reads.
//
// Not a native <select>: beside the custom folder pill, native dropdown chrome
// reads as two different apps.
//
// `open` is CONTROLLED by the caller: the new-chat row has three pop-ups that
// must be mutually exclusive, and only the caller knows its siblings.

import { useHostModels } from '@patch/client';
import type { ReactNode, RefObject, JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import { Popover } from './Popover.js';
import { compactModelLabel } from '@patch/wire';
import { ModelPopup } from './ModelPopup.js';

export interface ModelPickerProps {
  /** The model in force, as an id; `null` when there is none to name, and the pill reads `placeholder`. */
  selected: string | null;
  /** The host whose catalogue the picker lists; the catalogue is per host. */
  hostId: string | null;
  /** The account the chat is locked to: credit is judged on it alone. */
  lockedAccountId?: string | null;
  onSelect: (modelId: string) => void;
  open: boolean;
  onToggle: () => void;
  /** Supplied by the caller because click-off dismissal is coordinated across every open pop-up (see `useDismissOnClickOff`). */
  anchorRef: RefObject<HTMLDivElement | null>;
  /** `data-testid` for the pill; the pop-up's ids are shared between callers. */
  testId: string;
  /**
   * `crumb` renders the pill as a header breadcrumb segment (spec/14 § Chat panel header);
   * `field` as a form row's control, the same box and arrow as `Select`.
   */
  variant?: 'pill' | 'crumb' | 'field';
  disabled?: boolean;
  placeholder?: string;
  /** A line printed above the list, e.g. which turn a change will affect while a turn is running. */
  note?: string | null;
  /** A chosen model is awaiting the host's confirmation. */
  pending?: boolean;
  /** Pill text in place of the model's name, for a place that offers the change as an action. */
  triggerLabel?: string;
  /** Glyph drawn before the name. */
  icon?: ReactNode;
  /** The pill itself shows the chosen model, so it is drawn filled like a pressed chip. */
  active?: boolean;
  /** Read the model by its short name ("Opus 5.5") — the composer's row has no room for more (spec/14 § Composer). */
  compact?: boolean;
  /** A first choice that stores no model; the pill reads its label while `selected` is null. */
  lead?: { label: string; onPick: () => void };
  /** Grey out models whose provider is out of credit (default); a job leaves them choosable. */
  withholdSpent?: boolean;
}

export function ModelPicker({
  hostId,
  selected,
  onSelect,
  open,
  onToggle,
  anchorRef,
  testId,
  variant = 'pill',
  disabled = false,
  placeholder = 'Choose a model…',
  note = null,
  pending = false,
  triggerLabel,
  icon,
  active = false,
  compact = false,
  lockedAccountId = null,
  lead,
  withholdSpent = true,
}: ModelPickerProps): JSX.Element {
  const catalog = useHostModels(hostId);
  // The short name, with or without a catalogue (absent until an AI is
  // connected). An id with no short form shows as itself — surfaced, never blanked.
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label =
    selected === null ? (lead?.label ?? placeholder) : compactModelLabel(selected, catalogueLabel);
  const rawId = selected !== null && label === selected;

  return (
    <div className={`model-picker ${variant === 'pill' ? '' : `as-${variant}`}`} ref={anchorRef}>
      <button
        type="button"
        className={`model-pill ${variant === 'pill' ? 'chip' : `as-${variant}`} ${pending ? 'is-pending' : ''} ${active ? 'selected' : ''}`}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="model"
        disabled={disabled}
        onClick={onToggle}
      >
        {icon}
        <span className={`model-pill-label ${triggerLabel || compact || !rawId ? '' : 'mono'}`}>
          {triggerLabel ?? label}
        </span>
        {variant === 'field' ? (
          <ChevronDown size={16} aria-hidden />
        ) : (
          <span className="model-pill-caret" aria-hidden>
            ▾
          </span>
        )}
      </button>
      {open ? (
        <Popover
          anchorRef={anchorRef}
          onClose={onToggle}
          role="listbox"
          testId="model-popup"
          className="model-popup has-search"
        >
          <ModelPopup
            hostId={hostId}
            selected={selected}
            lockedAccountId={lockedAccountId}
            note={note}
            onSelect={onSelect}
            lead={lead}
            withholdSpent={withholdSpent}
          />
        </Popover>
      ) : null}
    </div>
  );
}
