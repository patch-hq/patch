// Generic dropdown/picker: a pill naming the current choice, opening a list
// of options as a dismissible sheet. Same shape as `ModelPicker` (spec/15 §
// New chat flow → Model picker) — pill + list + a tick on the active option,
// a Popover, like every other dismissible list in this app — generalised so the job editor's Skill,
// Model and Folder fields (spec/15 § Job editor: "skill is a dropdown of the
// target folder's skills", "Model … offering the chosen host's catalogue")
// can all reuse ONE picker rather than three separate wrapping-chip rows.

import React from 'react';
import { Pressable, ScrollView, Text, TextInput, type ViewInstance } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { type Anchor, usePopoverPlace } from '../lib/popoverPlace';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';
import { Popover } from './ui/Popover';
import { PressableRow } from './ui/PressableRow';

interface OptionPickerOption {
  id: string;
  label: string;
  /** A heading the option sits under; shown once above each run of options sharing it. */
  group?: string;
}

export function OptionPicker({
  testID,
  selectedId,
  selectedLabel,
  options,
  onSelect,
  emptyText,
  disabled = false,
  searchPlaceholder,
}: {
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
  /** Shown in the open list instead of any options, when there are none. */
  emptyText: string;
  disabled?: boolean;
  /** A long list: a search field above it, filtering by label, with this placeholder. */
  searchPlaceholder?: string;
}): React.ReactElement {
  const colors = useTheme();
  const { beside } = usePopoverPlace();
  const pillRef = React.useRef<ViewInstance>(null);
  // The pill's rect in the window, taken as the list opens; null while closed.
  const [anchor, setAnchor] = React.useState<Anchor | null>(null);
  const [query, setQuery] = React.useState('');
  const close = (): void => {
    setAnchor(null);
    setQuery('');
  };
  const q = query.trim().toLowerCase();
  const shown = q === '' ? options : options.filter((o) => o.label.toLowerCase().includes(q));

  return (
    <>
      <Pressable
        ref={pillRef}
        testID={testID}
        disabled={disabled}
        onPress={() =>
          pillRef.current?.measureInWindow((x, y, width, height) =>
            setAnchor({ x, y, width, height }),
          )
        }
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          alignSelf: 'flex-start',
          minWidth: 160,
          justifyContent: 'space-between',
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderRadius: radii.md,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: pressed ? colors.accentTint : colors.paperRaised,
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 0,
            color: colors.ink,
            fontFamily: fonts.body,
            fontSize: textMin,
          }}
        >
          {selectedLabel}
        </Text>
        <ChevronDown size={14} color={colors.ink3} />
      </Pressable>

      {anchor === null ? null : (
        <Popover
          testID={`${testID}-list`}
          name="OptionPicker"
          onClose={close}
          place={beside(anchor, 'left', searchPlaceholder === undefined ? 360 : 520)}
          dismissLabel={`Dismiss ${testID} list`}
        >
          {searchPlaceholder !== undefined ? (
            <TextInput
              testID={`${testID}-search`}
              placeholder={searchPlaceholder}
              placeholderTextColor={colors.ink3}
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              autoCapitalize="none"
              style={{
                marginHorizontal: space.md,
                marginBottom: space.xs,
                paddingHorizontal: space.sm,
                paddingVertical: space.xs,
                borderWidth: 1,
                borderColor: colors.divider,
                borderRadius: radii.md,
                color: colors.ink,
                fontFamily: fonts.body,
                fontSize: 15,
              }}
            />
          ) : null}
          {shown.length === 0 ? (
            <Text
              testID={`${testID}-empty`}
              style={{
                color: colors.ink3,
                paddingHorizontal: space.md,
                paddingVertical: space.sm,
                fontSize: textMin,
              }}
            >
              {options.length === 0 ? emptyText : 'Nothing matches'}
            </Text>
          ) : (
            <ScrollView>
              {shown.map((o, n) => {
                const active = o.id === selectedId;
                const heading = o.group !== undefined && o.group !== shown[n - 1]?.group;
                return (
                  <React.Fragment key={o.id}>
                    {heading ? (
                      <Text
                        testID={`${testID}-group-${o.group}`}
                        style={{
                          color: colors.ink3,
                          fontFamily: fonts.body,
                          fontSize: textMin,
                          paddingHorizontal: space.md,
                          paddingTop: space.sm,
                        }}
                      >
                        {o.group}
                      </Text>
                    ) : null}
                    <PressableRow
                      popover
                      testID={`${testID}-option-${o.id === '' ? 'default' : o.id}`}
                      label={o.label}
                      current={active}
                      onPress={() => {
                        close();
                        onSelect(o.id);
                      }}
                    />
                  </React.Fragment>
                );
              })}
            </ScrollView>
          )}
        </Popover>
      )}
    </>
  );
}
