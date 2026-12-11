// The row under the input (spec/15 § Composer): the standing settings for the
// next turn on the left; context ring and Send (or Stop, or Save when editing)
// on the right.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ArrowUp, CircleGauge, CircleUserRound, Square } from 'lucide-react-native';
import { sendLabel } from '@patch/wire';
import { permissionModeLabel } from '../../lib/permissionModes';
import { radii, space, typography, useTheme } from '../../lib/theme';
import type { ChatRow } from '../../stores/types';
import { ContextRing } from '../ContextRing';
import { ModelPicker } from '../ModelPicker';
import type { NewChatSetup } from '../Composer';
import {
  ACTION_HEIGHT,
  ACTION_SIZE,
  ICON_SIZE,
  ICON_STROKE,
  SEND_ICON_SIZE,
  SEND_STOP_HIT_SLOP,
  SEND_STOP_VISUAL_SIZE,
  STOP_ICON_SIZE,
} from './constants';
import { accountsOutage } from '../../lib/usage';
import { usePresenceStore } from '../../stores/presenceStore';
import { useHostGate } from './useHostGate';
import { EFFORT_LABELS, type useAgentControls } from './useAgentControls';

export interface ActionRowProps {
  chatId: string;
  row: ChatRow | undefined;
  setup?: NewChatSetup;
  agent: ReturnType<typeof useAgentControls>;
  edit?: { onSave(text: string): void; onCancel(): void };
  isNewChatDraft: boolean;
  running: boolean;
  draft: string;
  showStop: boolean;
  sendDisabled: boolean;
  submit(): void;
  stopTurn(): void;
}

export function ComposerActionRow(props: ActionRowProps): React.ReactElement {
  const colors = useTheme();
  const { chatId, row, setup, edit, running, draft } = props;
  const { linkDown, linkReason, daemon } = useHostGate();
  const hostId = setup ? setup.hostId : (row?.hostId ?? null);
  const hostAccounts = usePresenceStore((s) =>
    hostId ? (s.hosts[hostId]?.accounts[props.agent.accountBackend]?.accounts ?? null) : null,
  );
  const [usageNow, setUsageNow] = React.useState(() => Date.now());
  const outage = accountsOutage(
    (hostAccounts ?? []).filter((a) => !('kind' in a && a.kind === 'apiKey')),
    usageNow,
  );
  const outageResetsAt = outage?.resetsAt;
  React.useEffect(() => {
    if (outageResetsAt === undefined) return;
    // Re-evaluate once the pool refills, so Send comes back by itself.
    const id = setTimeout(
      () => setUsageNow(Date.now()),
      Math.max(0, outageResetsAt - Date.now()) + 1000,
    );
    return () => clearTimeout(id);
  }, [outageResetsAt]);
  const outOfUsage = outage !== null;
  const { showStop, sendDisabled, submit, stopTurn } = props;
  const {
    permissionMode,
    chatModel,
    pendingModel,
    chooseModel,
    showEffort,
    pendingEffort,
    effortShown,
    setEffortMenuOpen,
    setModeMenuOpen,
    setAccountMenuOpen,
    ModeIcon,
    bypass,
  } = props.agent;
  return (
    <>
      {/* Action row. Everything that acts on the message is here, left to
          right; the send button is pushed to the RIGHT edge by the flexible
          spacer, keeping it where the thumb already expects it. */}
      <View
        testID="composer-actions-row"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.xs,
          minWidth: 0,
          // With the column's 4 gap, 8 between the field and this row.
          marginTop: space.xs,
        }}
      >
        {/* Settings (spec/15 § Composer): the standing settings for the next
            turn, as icons so the row stays one line — approval mode, model
            by its short name, account, effort. Same order as web. */}
        {!edit ? (
          <View
            testID="composer-settings-row"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}
          >
            <Pressable
              testID="permission-mode-padlock"
              onPress={() => setModeMenuOpen(true)}
              // A mode change is a socket frame with nothing to queue it into —
              // disabled, visibly, rather than dropped (spec/12). Before the
              // chat exists it is only a pick, so it never disables.
              disabled={linkDown && !setup}
              style={({ pressed }) => ({
                width: ACTION_SIZE,
                height: ACTION_HEIGHT,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radii.md,
                backgroundColor: pressed ? colors.divider : 'transparent',
              })}
              accessibilityRole="button"
              accessibilityLabel={`Permission mode: ${
                permissionMode === undefined
                  ? 'not reported yet'
                  : permissionModeLabel(permissionMode)
              }`}
            >
              <ModeIcon
                size={ICON_SIZE}
                strokeWidth={ICON_STROKE}
                color={bypass ? colors.red : colors.ink3}
              />
            </Pressable>
            <ModelPicker
              hostId={setup ? setup.hostId : row?.hostId ? row.hostId : null}
              selected={setup ? setup.model : (pendingModel ?? chatModel)}
              pending={pendingModel !== null}
              onSelect={chooseModel}
              disabled={linkDown && !setup}
              variant="compact"
              recents
              testID="composer-model-pill"
              note={
                setup
                  ? undefined
                  : running
                    ? 'Applies to your next message — this turn keeps its model'
                    : 'Applies to your next message'
              }
            />
            {showEffort ? (
              <Pressable
                testID="composer-effort"
                onPress={() => setEffortMenuOpen(true)}
                disabled={linkDown && !setup}
                style={({ pressed }) => ({
                  width: ACTION_SIZE,
                  height: ACTION_HEIGHT,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: radii.md,
                  backgroundColor: pressed ? colors.divider : 'transparent',
                  opacity: pendingEffort !== null ? 0.55 : 1,
                })}
                accessibilityRole="button"
                accessibilityLabel={`Thinking effort: ${effortShown === null ? 'the model decides' : EFFORT_LABELS[effortShown]}`}
              >
                <CircleGauge size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
              </Pressable>
            ) : null}
            <Pressable
              testID="chat-account"
              onPress={() => setAccountMenuOpen(true)}
              style={({ pressed }) => ({
                width: ACTION_SIZE,
                height: ACTION_HEIGHT,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radii.md,
                backgroundColor: pressed ? colors.divider : 'transparent',
              })}
              accessibilityRole="button"
              accessibilityLabel={`Account: ${
                setup
                  ? setup.accountId === null
                    ? 'by strategy'
                    : setup.accountId
                  : (row?.account?.label ?? 'by strategy')
              }`}
            >
              <CircleUserRound size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
            </Pressable>
          </View>
        ) : null}
        <View testID="composer-actions-spacer" style={{ flex: 1, minWidth: space.xs }} />
        {!props.isNewChatDraft && !edit ? (
          <ContextRing chatId={chatId} size={ACTION_HEIGHT} />
        ) : null}
        {edit ? (
          <>
            <Pressable
              testID="queued-edit-cancel"
              accessibilityRole="button"
              accessibilityLabel="Cancel edit"
              onPress={edit.onCancel}
              hitSlop={8}
            >
              <Text style={{ ...typography.meta, color: colors.ink3 }}>Cancel</Text>
            </Pressable>
            <Pressable
              testID="queued-edit-save"
              accessibilityRole="button"
              accessibilityLabel="Save edit"
              onPress={submit}
              hitSlop={8}
            >
              <Text style={{ ...typography.meta, color: colors.leaf, fontWeight: '600' }}>
                Save
              </Text>
            </Pressable>
          </>
        ) : showStop ? (
          <Pressable
            testID="composer-stop"
            onPress={stopTurn}
            disabled={linkDown}
            hitSlop={SEND_STOP_HIT_SLOP}
            style={({ pressed }) => ({
              width: SEND_STOP_VISUAL_SIZE,
              height: SEND_STOP_VISUAL_SIZE,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              backgroundColor: linkDown ? colors.divider : pressed ? colors.inkFaint : colors.ink2,
            })}
            accessibilityRole="button"
            accessibilityLabel={
              linkDown ? `Stop unavailable — ${linkReason ?? 'disconnected'}` : 'Stop turn'
            }
          >
            <Square size={STOP_ICON_SIZE} color={colors.paperRaised} fill={colors.paperRaised} />
          </Pressable>
        ) : (
          <Pressable
            onPress={submit}
            disabled={sendDisabled}
            hitSlop={SEND_STOP_HIT_SLOP}
            style={({ pressed }) => ({
              width: SEND_STOP_VISUAL_SIZE,
              height: SEND_STOP_VISUAL_SIZE,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              backgroundColor: sendDisabled
                ? colors.divider
                : pressed
                  ? colors.leafSoft
                  : colors.leaf,
            })}
            accessibilityRole="button"
            accessibilityLabel={
              // A message typed over a hand-off ends it: the button says so.
              sendLabel(row?.chatStatus, draft.trim().length > 0) ??
              (outOfUsage
                ? 'Send message (queued until usage resets)'
                : linkDown || daemon !== 'online'
                  ? 'Send message (queued until the agent reconnects)'
                  : running
                    ? 'Send message (queued after the current turn)'
                    : 'Send message')
            }
          >
            <ArrowUp size={SEND_ICON_SIZE} color={colors.onAccent} />
          </Pressable>
        )}
      </View>
    </>
  );
}
