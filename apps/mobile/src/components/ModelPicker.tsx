// The phone's model control (spec/15 § New chat flow → Model picker): a pill naming the model a chat
// starts on, opening a searchable list of the host's live catalogue.
//
// The composer's `compact` pill only reads the catalogue once it is first
// opened, so opening a chat is not a round trip for a list nobody asked to see.
import React from 'react';
import { compactModelLabel } from '@patch/wire';
import { useHostModels } from '@patch/client';
import { ModelList } from './ModelList';
import { ModelPill, type ModelPillVariant } from './ModelPill';
import { Popover, SEARCH_LIST_WIDTH, usePopover } from './ui/Popover';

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
  lead,
}: {
  /** The host this chat will run on — the catalogue is that host's. */
  hostId: string | null;
  /** The model in force as an id, or null when there is none to name yet. */
  selected: string | null;
  onSelect: (modelId: string) => void;
  disabled?: boolean;
  variant?: ModelPillVariant;
  testID?: string;
  /** A change has been asked for and the host has not confirmed it yet. */
  pending?: boolean;
  /** One line above the options, e.g. which turn a change applies to. */
  note?: string;
  /** Fill the pill solid: a model has been chosen and it should read at a glance. */
  highlighted?: boolean;
  /** A first choice that stores no model, ticked while `selected` is null (a job's "Job default"). */
  lead?: { label: string; onPick: () => void };
}): React.ReactElement {
  const pill = usePopover();
  const compact = variant === 'compact';
  const [wanted, setWanted] = React.useState(!compact);
  const catalog = useHostModels(wanted ? hostId : null);

  // An id the catalogue lacks (retired, or not loaded yet) reads as the raw id:
  // surfaced, never blanked or swapped for a neighbour.
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label =
    selected === null
      ? (lead?.label ?? 'Choose a model…')
      : variant === 'full'
        ? (catalogueLabel ?? selected)
        : compactModelLabel(selected, catalogueLabel);

  return (
    <>
      <ModelPill
        ref={pill.ref}
        testID={testID}
        label={label}
        variant={variant}
        disabled={disabled}
        pending={pending}
        highlighted={highlighted}
        onPress={() => {
          setWanted(true);
          pill.open();
        }}
      />
      <Popover
        of={pill}
        testID="model-picker-list"
        name="ModelPicker"
        minWidth={SEARCH_LIST_WIDTH}
        dismissLabel="Dismiss model list"
      >
        <ModelList
          hostId={hostId}
          catalog={catalog}
          reload={catalog.reload}
          selected={selected}
          {...(lead === undefined
            ? {}
            : {
                lead: {
                  label: lead.label,
                  onPick: () => {
                    pill.close();
                    lead.onPick();
                  },
                },
              })}
          {...(note === undefined ? {} : { note })}
          onPick={(id) => {
            pill.close();
            onSelect(id);
          }}
        />
      </Popover>
    </>
  );
}
