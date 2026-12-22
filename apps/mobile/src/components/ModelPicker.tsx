// The phone's model control (spec/15 § New chat flow → Model picker): a pill
// naming the model a chat starts on; one tap opens a searchable list of the
// host's live catalogue over the composer, where the permission-mode list opens
// too — never under the header, where a screen's own ⋯ menu drops.
//
// The composer's `compact` pill only reads the catalogue once it is first
// opened, so opening a chat is not a round trip for a list nobody asked to see.
import React from 'react';
import { compactModelLabel } from '@patch/wire';
import { useHostModels } from '@patch/client';
import { useAnchor, usePopoverPlace } from '../lib/popoverPlace';
import { ModelList } from './ModelList';
import { ModelPill } from './ModelPill';
import { Popover } from './ui/Popover';

export function ModelPicker({
  hostId,
  selected,
  onSelect,
  disabled = false,
  variant = 'full',
  testID = 'new-chat-model-pill',
  pending = false,
  note,
  highlighted = false,
}: {
  /** The host this chat will run on — the catalogue is that host's. */
  hostId: string | null;
  /** The model in force as an id, or null when there is none to name yet. */
  selected: string | null;
  onSelect: (modelId: string) => void;
  disabled?: boolean;
  variant?: 'full' | 'compact';
  testID?: string;
  /** A change has been asked for and the host has not confirmed it yet. */
  pending?: boolean;
  /** One line above the options, e.g. which turn a change applies to. */
  note?: string;
  /** Fill the pill solid: a model has been chosen and it should read at a glance. */
  highlighted?: boolean;
}): React.ReactElement {
  const { beside } = usePopoverPlace();
  const pill = useAnchor();
  const compact = variant === 'compact';
  const [wanted, setWanted] = React.useState(!compact);
  const catalog = useHostModels(wanted ? hostId : null);

  // An id the catalogue lacks (retired, or not loaded yet) reads as the raw id:
  // surfaced, never blanked or swapped for a neighbour.
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label =
    selected === null
      ? 'Choose a model…'
      : compact
        ? compactModelLabel(selected, catalogueLabel)
        : (catalogueLabel ?? selected);

  return (
    <>
      <ModelPill
        ref={pill.ref}
        testID={testID}
        label={label}
        compact={compact}
        disabled={disabled}
        pending={pending}
        highlighted={highlighted}
        onPress={() => {
          setWanted(true);
          pill.open();
        }}
      />
      {pill.anchor === null ? null : (
        <Popover
          testID="model-picker-list"
          name="ModelPicker"
          onClose={pill.close}
          place={beside(pill.anchor, 'auto', 360)}
          dismissLabel="Dismiss model list"
        >
          <ModelList
            hostId={hostId}
            catalog={catalog}
            reload={catalog.reload}
            selected={selected}
            {...(note === undefined ? {} : { note })}
            onPick={(id) => {
              pill.close();
              onSelect(id);
            }}
          />
        </Popover>
      )}
    </>
  );
}
