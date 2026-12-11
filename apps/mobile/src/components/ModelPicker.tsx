// The phone's model control (spec/15 § New chat flow → Model picker): a pill
// that names the model a chat will start on, opening the chosen host's live
// catalogue as a list.
//
// It mirrors the web picker's BEHAVIOUR — pill + list, a tick on the model in
// force, the catalogue's own loading/error state shown in place of the options
// — in mobile terms: a Modal with a tap-anywhere backdrop, as every other
// dismissible surface on this app uses (see `AnchoredMenu`). Open state is
// owned here because, unlike web's new-chat row, this screen has no sibling
// pop-up to stay mutually exclusive with.
//
// The chat composer reuses it as its model pill (spec/15 § Composer — Model
// pill): `variant="compact"` reads a short friendly name ("Opus 5.5"), and the
// catalogue is only fetched the first time the list is opened — every chat open
// would otherwise be a round trip to the host for a list nobody asked to see.
//
// Wherever the pill sits, the list opens over the composer at the foot of the
// screen, where the permission-mode list opens too. Never under the header:
// that is where a screen's own ⋯ menu drops, and a list opened from the
// new-chat screen's inline pill read as belonging to that instead (Todoist
// 6hf6qqRgf568HmPc).

import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown, Cpu } from 'lucide-react-native';
import { useModelCatalog } from '../lib/models';
import { compactModelLabel } from '../lib/modelLabel';
import { recentModelPicks } from '../lib/newChatSetup';
import { useChatStore } from '../stores/chatStore';
import { AnchoredMenu } from './AnchoredMenu';
import { fixed, fonts, radii, space, textMin, useTheme } from '../lib/theme';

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
  recents = false,
}: {
  /** The host this chat will run on — the catalogue is that host's. */
  hostId: string | null;
  /** The model in force as an id, or null when there is none to name yet. */
  selected: string | null;
  onSelect: (modelId: string) => void;
  disabled?: boolean;
  /** `compact`: the composer's short pill, catalogue read on first open. */
  variant?: 'full' | 'compact';
  testID?: string;
  /** A change has been asked for and the host has not confirmed it yet. */
  pending?: boolean;
  /** One line above the options, e.g. which turn a change applies to. */
  note?: string;
  /** Fill the pill solid: a model has been chosen and it should read at a glance. */
  highlighted?: boolean;
  /**
   * The pill opens a short menu — the host's recent models, then "All models…"
   * for the full catalogue list — instead of the catalogue straight away.
   */
  recents?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const compact = variant === 'compact';
  // Latches on the first open, so a compact pill's catalogue — once read —
  // stays for the label and the next open instead of being dropped on close.
  const [wanted, setWanted] = React.useState(!compact);
  const catalog = useModelCatalog(wanted ? hostId : null);

  // An id the catalogue does not carry (retired since, or not loaded yet) reads
  // as the raw id — surfaced, never blanked or swapped for a neighbour. The
  // compact pill reduces either to its short form (`compactModelLabel`).
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label =
    selected === null
      ? 'Choose a model…'
      : compact
        ? compactModelLabel(selected, catalogueLabel)
        : (catalogueLabel ?? selected);

  // Read when the menu opens, so a chat changing elsewhere never reorders it.
  const chats = useChatStore.getState().chats;
  const recentModels = React.useMemo(
    () => (menuOpen && hostId ? recentModelPicks(chats, hostId, catalog.models) : []),
    // Deliberately not keyed on `chats`: the list stays frozen while open.
    [menuOpen, hostId, catalog.models],
  );

  return (
    <>
      <Pressable
        testID={testID}
        accessibilityLabel="model"
        accessibilityRole="button"
        accessibilityState={{ disabled, busy: pending }}
        disabled={disabled}
        onPress={() => {
          setWanted(true);
          if (recents) setMenuOpen(true);
          else setOpen(true);
        }}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: compact ? 6 : space.xs,
          paddingHorizontal: compact ? space.sm : space.md,
          paddingVertical: space.xs,
          borderRadius: radii.pill,
          ...(compact
            ? {}
            : { borderWidth: 1, borderColor: highlighted ? colors.leaf : colors.divider }),
          backgroundColor: highlighted
            ? colors.leaf
            : pressed
              ? compact
                ? colors.divider
                : colors.accentTint
              : compact
                ? 'transparent'
                : colors.paperRaised,
          // The full pill is capped so a long model id can't squeeze the
          // screen title it sits beside. The compact pill carries the short
          // name ("Opus 5.5") and never shrinks or truncates it.
          ...(compact ? {} : { maxWidth: 170 }),
          flexShrink: 0,
          opacity: pending ? 0.6 : 1,
        })}
      >
        {compact ? <Cpu size={20} strokeWidth={1.75} color={colors.ink3} /> : null}
        <Text
          numberOfLines={compact ? undefined : 1}
          style={{
            color: highlighted ? colors.onAccent : colors.ink2,
            fontFamily: highlighted ? fonts.bodyBold : fonts.body,
            fontSize: textMin,
            ...(compact ? {} : { flexShrink: 1 }),
          }}
        >
          {label}
        </Text>
        {compact ? null : (
          <ChevronDown size={14} color={highlighted ? colors.onAccent : colors.ink3} />
        )}
      </Pressable>

      {recents ? (
        <AnchoredMenu
          visible={menuOpen}
          items={[
            ...recentModels.map((m) => ({
              id: m.id,
              label: m.label,
              testID: `model-menu-option-${m.id}`,
              selected: m.id === selected,
            })),
            { id: '', label: 'All models…', testID: 'model-menu-all' },
          ]}
          onSelect={(id) => {
            if (id === '') setOpen(true);
            else onSelect(id);
          }}
          onDismiss={() => setMenuOpen(false)}
          placement="bottom"
        />
      ) : null}

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        {/* Tap anywhere outside to dismiss; nothing is chosen by dismissing. */}
        <Pressable
          style={{ flex: 1 }}
          onPress={() => setOpen(false)}
          accessibilityLabel="Dismiss model list"
        >
          <View
            testID="model-picker-list"
            style={{
              position: 'absolute',
              bottom: insets.bottom + space.xxxl + space.md,
              left: space.md,
              right: space.md,
              maxHeight: 360,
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
            {/* The catalogue's own state stands in the options' place — NO
                FALLBACK, so a failed read is read out rather than papered over
                with a list this host may not serve. */}
            {note !== undefined && catalog.status !== 'error' ? (
              <Text
                testID="model-picker-note"
                style={{
                  color: colors.ink3,
                  paddingHorizontal: space.md,
                  paddingVertical: space.xs,
                  fontSize: textMin,
                }}
              >
                {note}
              </Text>
            ) : null}
            {catalog.status === 'error' ? (
              <Text
                testID="new-chat-model-error"
                style={{
                  color: colors.red,
                  paddingHorizontal: space.md,
                  paddingVertical: space.sm,
                  fontSize: textMin,
                }}
              >
                {`Couldn't load models: ${catalog.error}`}
              </Text>
            ) : null}
            {catalog.status === 'error' ? (
              <Pressable
                testID="new-chat-model-retry"
                onPress={catalog.reload}
                accessibilityRole="button"
                accessibilityLabel="Retry loading models"
                style={{ paddingHorizontal: space.md, paddingVertical: space.sm }}
              >
                <Text style={{ color: colors.ink2, fontFamily: fonts.bodyBold, fontSize: textMin }}>
                  Retry
                </Text>
              </Pressable>
            ) : catalog.status !== 'ready' ? (
              <Text
                testID="new-chat-model-loading"
                style={{
                  color: colors.ink3,
                  paddingHorizontal: space.md,
                  paddingVertical: space.sm,
                  fontSize: textMin,
                }}
              >
                Loading models…
              </Text>
            ) : catalog.models.length === 0 ? (
              <Text
                testID="new-chat-model-empty"
                style={{
                  color: colors.ink3,
                  paddingHorizontal: space.md,
                  paddingVertical: space.sm,
                  fontSize: textMin,
                }}
              >
                No models on this host.
              </Text>
            ) : (
              <ScrollView>
                {catalog.models.map((m) => {
                  const active = m.id === selected;
                  return (
                    <Pressable
                      key={m.id}
                      testID={`new-chat-model-option-${m.id}`}
                      onPress={() => {
                        setOpen(false);
                        onSelect(m.id);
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
                        style={{ color: active ? colors.leaf : colors.ink, flex: 1, fontSize: 15 }}
                      >
                        {m.label}
                      </Text>
                      {active ? <Check size={16} color={colors.leaf} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}
