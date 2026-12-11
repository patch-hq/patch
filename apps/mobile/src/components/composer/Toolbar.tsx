import React from 'react';
import { Pressable, View } from 'react-native';
import {
  CircleGauge,
  CircleUserRound,
  ShieldAlert,
  ShieldCheck,
  ShieldEllipsis,
  ShieldOff,
  ShieldQuestion,
} from 'lucide-react-native';
import type { PermissionMode } from '@patch/wire';
import { permissionModeLabel } from '../../lib/permissionModes';
import { radii, useTheme } from '../../lib/theme';
import { AccountMenu } from '../AccountMenu';
import { AnchoredMenu } from '../AnchoredMenu';
import { ModelPicker } from '../ModelPicker';
import { ACTION_HEIGHT, ACTION_SIZE, ICON_SIZE, ICON_STROKE } from './metrics';
import { EFFORT_LABELS, type ChatSettings, type NewChatSetup } from './useChatSettings';

/** The shield's glyph for each mode: what the next turn is allowed to do. */
function permissionModeIcon(mode: PermissionMode | string): typeof ShieldCheck {
  switch (mode) {
    case 'acceptEdits':
      return ShieldEllipsis;
    case 'plan':
      return ShieldQuestion;
    case 'auto':
      return ShieldAlert;
    case 'bypassPermissions':
      return ShieldOff;
    default:
      return ShieldCheck;
  }
}

/**
 * The standing settings for the next turn as icons, so the row stays one line:
 * approval mode, model by its short name, effort, account.
 */
export function Toolbar({
  settings,
  setup,
  hostId,
  chatHostId,
  running,
  linkDown,
}: {
  settings: ChatSettings;
  setup: NewChatSetup | undefined;
  /** The host the account list is read from. */
  hostId: string | null;
  chatHostId: string | null;
  running: boolean;
  linkDown: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const [menu, setMenu] = React.useState<'mode' | 'effort' | 'account' | null>(null);
  const ModeIcon = permissionModeIcon(settings.permissionMode ?? 'default');
  // A change is a socket frame with nothing to queue it into: disabled, visibly,
  // rather than dropped. Before the chat exists it is only a pick.
  const frozen = linkDown && !setup;
  const button = (pressed: boolean) => ({
    width: ACTION_SIZE,
    height: ACTION_HEIGHT,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: radii.md,
    backgroundColor: pressed ? colors.divider : 'transparent',
  });
  return (
    <View
      testID="composer-settings-row"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}
    >
      <Pressable
        testID="permission-mode-padlock"
        onPress={() => setMenu('mode')}
        disabled={frozen}
        style={({ pressed }) => button(pressed)}
        accessibilityRole="button"
        accessibilityLabel={`Permission mode: ${
          settings.permissionMode === undefined
            ? 'not reported yet'
            : permissionModeLabel(settings.permissionMode)
        }`}
      >
        <ModeIcon
          size={ICON_SIZE}
          strokeWidth={ICON_STROKE}
          color={settings.bypass ? colors.red : colors.ink3}
        />
      </Pressable>
      <ModelPicker
        hostId={setup ? setup.hostId : chatHostId}
        selected={setup ? setup.model : (settings.pendingModel ?? settings.chatModel)}
        pending={settings.pendingModel !== null}
        onSelect={settings.chooseModel}
        disabled={frozen}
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
      {settings.showEffort ? (
        <Pressable
          testID="composer-effort"
          onPress={() => setMenu('effort')}
          disabled={frozen}
          style={({ pressed }) => ({
            ...button(pressed),
            opacity: settings.effortPending ? 0.55 : 1,
          })}
          accessibilityRole="button"
          accessibilityLabel={`Thinking effort: ${
            settings.effortShown === null
              ? 'the model decides'
              : EFFORT_LABELS[settings.effortShown]
          }`}
        >
          <CircleGauge size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
        </Pressable>
      ) : null}
      <Pressable
        testID="chat-account"
        onPress={() => setMenu('account')}
        style={({ pressed }) => button(pressed)}
        accessibilityRole="button"
        accessibilityLabel={`Account: ${settings.accountLabel}`}
      >
        <CircleUserRound size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
      </Pressable>
      <AnchoredMenu
        visible={menu === 'mode'}
        items={settings.modeItems}
        onSelect={settings.onModeSelect}
        onDismiss={() => setMenu(null)}
        placement="bottom"
        // A modal's Android focus-steal would close the keyboard mid-type.
        nonModal
      />
      <AnchoredMenu
        visible={menu === 'effort'}
        items={settings.effortItems}
        onSelect={(id) => {
          setMenu(null);
          settings.onEffortSelect(id);
        }}
        onDismiss={() => setMenu(null)}
        placement="bottom"
        nonModal
      />
      <AccountMenu
        visible={menu === 'account'}
        backendId={settings.accountBackend}
        model={settings.chatModel}
        hostId={hostId}
        selectedId={settings.accountSelected}
        strategySelected={setup ? setup.accountId === null : false}
        onSelect={settings.onAccountSelect}
        onDismiss={() => setMenu(null)}
      />
    </View>
  );
}
