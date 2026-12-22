// ModelPicker — the app's ONE model control (spec/14 § Model selector).
//
// It is used in two places: the new-chat setup row, where it picks the model a
// chat will START on, and the chat header's model crumb, where it changes the
// model a live chat runs on from its next turn (spec/04 § Model). Those are the
// same question asked twice, so they are the same control — a second pill built
// beside this one would drift in styling, in how it reports a catalogue error,
// and in which host's catalogue it reads.
//
// Deliberately NOT a native <select>: in the setup row it sits directly beside
// the custom folder pill, and native dropdown chrome next to a custom pill reads
// as two different apps.
//
// Open state is CONTROLLED by the caller. The new-chat row has three pop-ups
// that must be mutually exclusive, and only the caller knows about its
// siblings; owning `open` here would let two lists overlap.

import { useHostModels } from '@patch/client';
import type { ReactNode, RefObject, JSX } from 'react';
import { Popover } from './Popover.js';
import { compactModelLabel } from '@patch/wire';
import { ModelPopup } from './ModelPopup.js';

export interface ModelPickerProps {
  /**
   * The model in force, as an id. `null` when there is none to name — the pill
   * then reads `placeholder` rather than inventing an id.
   */
  selected: string | null;
  /** The host whose catalogue the picker lists; the catalogue is per host. */
  hostId: string | null;
  /** The account the chat is locked to: credit is judged on it alone. */
  lockedAccountId?: string | null;
  onSelect: (modelId: string) => void;
  open: boolean;
  onToggle: () => void;
  /**
   * The anchor element's ref. Supplied by the caller because click-off
   * dismissal is coordinated across every open pop-up on the screen, which only
   * the caller can see (see `useDismissOnClickOff`).
   */
  anchorRef: RefObject<HTMLDivElement | null>;
  /** `data-testid` for the pill; the pop-up's ids are shared between callers. */
  testId: string;
  /**
   * `crumb` renders the pill as a header breadcrumb segment — the readout and
   * the control are one thing there (spec/14 § Chat panel header).
   */
  variant?: 'pill' | 'crumb';
  disabled?: boolean;
  placeholder?: string;
  /**
   * A line printed above the list, e.g. which turn a change will affect. The
   * chat header uses it while a turn is running; presenting a switch as instant
   * would misdescribe the reply streaming underneath it.
   */
  note?: string | null;
  /**
   * True while a chosen model is awaiting the host's confirmation. The pill
   * already reads the chosen model (the caller passes it as `selected`); this
   * only marks it as not-yet-settled.
   */
  pending?: boolean;
  /**
   * Text for the pill in place of the model's name — for a place that offers
   * the change as an action ("Change model", "More…") rather than reading the
   * model.
   */
  triggerLabel?: string;
  /** Glyph drawn before the name. */
  icon?: ReactNode;
  /**
   * True when the pill itself is what shows the chosen model — the new-chat
   * row draws it filled then, like a pressed chip, because no chip beside it
   * carries the choice.
   */
  active?: boolean;
  /**
   * Read the model by its short name ("Opus 5.5") — the composer's row has no
   * room for "Claude Opus 5.5", let alone a dated id (spec/14 § Composer).
   */
  compact?: boolean;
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
}: ModelPickerProps): JSX.Element {
  // The selectable models are LIVE: loaded from the host's catalogue, which
  // reads the backend's model list. NO baked-in array — that is what let the
  // picker go stale.
  const catalog = useHostModels(hostId);
  // The model always reads by its short name (`Opus 5`), the same one setup
  // and the chat header use — with or without a catalogue, which is absent
  // until an AI is connected. An id with no short form (a model retired since
  // the chat started, an unknown provider's id) shows as itself — surfaced,
  // never silently blanked.
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label = selected === null ? placeholder : compactModelLabel(selected, catalogueLabel);
  const rawId = selected !== null && label === selected;

  const popup = !open ? null : (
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
      />
    </Popover>
  );

  const trigger = (
    <div className={`model-picker ${variant === 'crumb' ? 'as-crumb' : ''}`} ref={anchorRef}>
      <button
        type="button"
        className={`model-pill ${variant === 'crumb' ? 'as-crumb' : 'chip'} ${pending ? 'is-pending' : ''} ${active ? 'selected' : ''}`}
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
        <span className="model-pill-caret" aria-hidden>
          ▾
        </span>
      </button>
      {popup}
    </div>
  );
  return trigger;
}
