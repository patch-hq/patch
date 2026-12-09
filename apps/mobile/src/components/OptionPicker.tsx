// Generic dropdown/picker: a pill naming the current choice, opening a list
// of options as a dismissible sheet. Same shape as `ModelPicker` (spec/15 §
// New chat flow → Model picker) — pill + list + a tick on the active option,
// a Modal with a tap-anywhere backdrop like every other dismissible surface
// in this app (`AnchoredMenu`) — generalised so the job editor's Skill,
// Model and Folder fields (spec/15 § Job editor: "skill is a dropdown of the
// target folder's skills", "Model … offering the chosen host's catalogue")
// can all reuse ONE picker rather than three separate wrapping-chip rows.

import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type ViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown } from 'lucide-react-native';
import { fixed, fonts, radii, space, textMin, useTheme } from '../lib/theme';

export interface OptionPickerOption {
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
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const pillRef = React.useRef<ViewInstance>(null);
  // The pill's rect in the window, taken as the list opens; null while closed.
  const [anchor, setAnchor] = React.useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );
  const a = anchor;
  const open = a !== null;
  const [query, setQuery] = React.useState('');
  const close = (): void => {
    setAnchor(null);
    setQuery('');
  };
  const q = query.trim().toLowerCase();
  const shown = q === '' ? options : options.filter((o) => o.label.toLowerCase().includes(q));

  // The list drops from under its pill, left-aligned to it and at least as wide;
  // when there is more room above than below it opens upward instead.
  const wanted = searchPlaceholder === undefined ? 360 : 520;
  const gap = space.xs;
  const roomBelow = a === null ? 0 : windowHeight - insets.bottom - (a.y + a.h) - gap - space.md;
  const roomAbove = a === null ? 0 : a.y - insets.top - gap - space.md;
  const below = roomBelow >= Math.min(wanted, roomAbove) || roomBelow >= wanted;
  const maxHeight = Math.max(120, Math.min(wanted, below ? roomBelow : roomAbove));
  const listWidth = a === null ? 0 : Math.min(Math.max(a.w, 240), windowWidth - 2 * space.md);
  const listLeft =
    a === null ? 0 : Math.min(Math.max(a.x, space.md), windowWidth - space.md - listWidth);
  const listPlacement =
    a === null
      ? {}
      : below
        ? { top: a.y + a.h + gap, left: listLeft, width: listWidth }
        : {
            top: 0,
            height: a.y - gap,
            justifyContent: 'flex-end' as const,
            left: listLeft,
            width: listWidth,
          };

  return (
    <>
      <Pressable
        ref={pillRef}
        testID={testID}
        disabled={disabled}
        onPress={() => pillRef.current?.measureInWindow((x, y, w, h) => setAnchor({ x, y, w, h }))}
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

      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <Pressable
          style={{ flex: 1 }}
          onPress={close}
          accessibilityLabel={`Dismiss ${testID} list`}
        >
          <View pointerEvents="box-none" style={{ position: 'absolute', ...listPlacement }}>
            <View
              style={{
                maxHeight,
                backgroundColor: colors.paperRaised,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.divider,
                paddingVertical: space.xs,
                elevation: 8,
                shadowColor: fixed.shadow,
                shadowOpacity: 0.18,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 4 },
              }}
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
                        <Pressable
                          testID={`${testID}-option-${o.id === '' ? 'default' : o.id}`}
                          onPress={() => {
                            close();
                            onSelect(o.id);
                          }}
                          style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            paddingVertical: space.sm,
                            paddingHorizontal: space.md,
                            backgroundColor: pressed ? colors.accentTint : 'transparent',
                          })}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              color: active ? colors.leaf : colors.ink,
                              fontFamily: fonts.body,
                              flex: 1,
                              fontSize: 15,
                            }}
                          >
                            {o.label}
                          </Text>
                          {active ? <Check size={16} color={colors.leaf} /> : null}
                        </Pressable>
                      </React.Fragment>
                    );
                  })}
                </ScrollView>
              )}
            </View>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}
