// A pill naming the current choice that opens the list of the others, for every single choice in the app.
import React from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { fieldHeight, fonts, radii, space, textMin, useTheme } from '../lib/theme';
import { Popover, PopoverNote, SEARCH_LIST_WIDTH, usePopover } from './ui/Popover';
import { PressableRow } from './ui/PressableRow';
import { SearchField } from './ui/SearchField';

interface OptionPickerOption {
  id: string;
  label: string;
  /** A heading the option sits under; shown once above each run of options sharing it. */
  group?: string;
}

interface Props {
  testID: string;
  /** The active option's id — drives the checkmark. Compared by id, not by
   * label: two options can legitimately share display text (e.g. a skill
   * literally named the same as another folder's). */
  selectedId: string;
  /** What the closed pill shows — the caller derives this (e.g. falling back
   * to a raw id the current option list no longer carries), same rule
   * `ModelPicker` follows: surfaced, never blanked or swapped for a neighbour. */
  selectedLabel: string;
  options: OptionPickerOption[];
  onSelect: (id: string) => void;
  /** Shown in the open list instead of any options; left out where there is always one. */
  emptyText?: string;
  /** A line under the options: what is still loading, or that there are no others. */
  note?: string | undefined;
  disabled?: boolean;
  /** A long list: a search field above it, filtering by label, with this placeholder. */
  searchPlaceholder?: string;
  /** Fill the width of its row, as a form's select does, instead of sizing to its label. */
  block?: boolean;
}

export function OptionPicker(props: Props): React.ReactElement {
  const { testID, disabled = false } = props;
  const colors = useTheme();
  const pill = usePopover();
  return (
    <>
      <Pressable
        ref={pill.ref}
        testID={testID}
        disabled={disabled}
        onPress={pill.open}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          alignSelf: props.block ? 'stretch' : 'flex-start',
          minWidth: 160,
          maxWidth: '100%',
          justifyContent: 'space-between',
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          ...(props.block ? { minHeight: fieldHeight } : {}),
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: pressed ? colors.accentTint : colors.paperRaised,
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            color: colors.ink,
            fontFamily: fonts.body,
            fontSize: textMin,
          }}
        >
          {props.selectedLabel}
        </Text>
        <ChevronDown size={14} color={colors.ink3} />
      </Pressable>

      <Popover
        of={pill}
        testID={`${testID}-list`}
        name="OptionPicker"
        dismissLabel={`Dismiss ${testID} list`}
        minWidth={props.searchPlaceholder === undefined ? undefined : SEARCH_LIST_WIDTH}
      >
        <OptionList
          {...props}
          onPick={(id) => {
            pill.close();
            props.onSelect(id);
          }}
        />
      </Popover>
    </>
  );
}

function OptionList({
  testID,
  selectedId,
  options,
  emptyText,
  note,
  searchPlaceholder,
  onPick,
}: Props & { onPick: (id: string) => void }): React.ReactElement {
  const [query, setQuery] = React.useState('');
  const q = query.trim().toLowerCase();
  const shown = q === '' ? options : options.filter((o) => o.label.toLowerCase().includes(q));
  return (
    <>
      {searchPlaceholder !== undefined ? (
        <SearchField
          testID={`${testID}-search`}
          placeholder={searchPlaceholder}
          value={query}
          onChangeText={setQuery}
        />
      ) : null}
      {shown.length === 0 ? (
        <PopoverNote testID={`${testID}-empty`}>
          {options.length === 0 ? emptyText : 'Nothing matches'}
        </PopoverNote>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled">
          {shown.map((o, n) => {
            const active = o.id === selectedId;
            const heading = o.group !== undefined && o.group !== shown[n - 1]?.group;
            return (
              <React.Fragment key={o.id}>
                {heading ? (
                  <PopoverNote testID={`${testID}-group-${o.group}`}>{o.group}</PopoverNote>
                ) : null}
                <PressableRow
                  popover
                  testID={`${testID}-option-${o.id === '' ? 'default' : o.id}`}
                  label={o.label}
                  current={active}
                  onPress={() => onPick(o.id)}
                />
              </React.Fragment>
            );
          })}
        </ScrollView>
      )}
      {note === undefined ? null : <PopoverNote testID={`${testID}-note`}>{note}</PopoverNote>}
    </>
  );
}
