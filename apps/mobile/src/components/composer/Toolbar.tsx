import React from 'react';
import { Pressable, View } from 'react-native';
import {
  Brain,
  ClipboardList,
  FilePen,
  Lock,
  LockOpen,
  Sparkles,
  UserRound,
  type LucideIcon,
} from 'lucide-react-native';
import type { PermissionMode } from '@patch/wire';
import { radii, useTheme } from '../../lib/theme';
import { AccountMenu } from '../AccountMenu';
import { AnchoredMenu } from '../AnchoredMenu';
import { ModelPicker } from '../ModelPicker';
import { usePopover } from '../ui/Popover';
import { ACTION_HEIGHT, ACTION_SIZE, ICON_SIZE, ICON_STROKE } from './metrics';
import { EFFORT_LABELS, type ChatSettings, type NewChatSetup } from './useChatSettings';
import { permissionModeLabel } from '@patch/client';

/** The glyph for each mode, as on desktop: what the next turn is allowed to do. */
function permissionModeIcon(mode: PermissionMode | string): LucideIcon {
  switch (mode) {
    case 'acceptEdits':
      return FilePen;
    case 'plan':
      return ClipboardList;
    case 'auto':
      return Sparkles;
    case 'bypassPermissions':
      return LockOpen;
    default:
      return Lock;
  }
}

/**
 * The standing settings for the next turn as icons, so the row stays one line:
 * approval mode, model by its short name, effort, account.
 */
export function Toolbar({
  settings,
  setup,
  chatHostId,
  running,
}: {
  settings: ChatSettings;
  setup: NewChatSetup | undefined;
  chatHostId: string | null;
  running: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const mode = usePopover();
  const effort = usePopover();
  const account = usePopover();
  const ModeIcon = permissionModeIcon(settings.permissionMode ?? 'default');
  const button = (pressed: boolean) => ({
    width: ACTION_SIZE,
    height: ACTION_HEIGHT,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: radii.radius,
    backgroundColor: pressed ? colors.divider : 'transparent',
  });
  return (
    <View
      testID="composer-settings-row"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 }}
    >
      <Pressable
        ref={mode.ref}
        testID="permission-mode-padlock"
        onPress={mode.open}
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
        selected={settings.chatModelShown}
        pending={settings.modelPending}
        onSelect={settings.chooseModel}
        variant="compact"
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
          ref={effort.ref}
          testID="composer-effort"
          onPress={effort.open}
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
          <Brain size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
        </Pressable>
      ) : null}
      <Pressable
        ref={account.ref}
        testID="chat-account"
        onPress={account.open}
        style={({ pressed }) => button(pressed)}
        accessibilityRole="button"
        accessibilityLabel={`Account: ${settings.accounts.label}`}
      >
        <UserRound size={ICON_SIZE} strokeWidth={ICON_STROKE} color={colors.ink3} />
      </Pressable>
      <AnchoredMenu of={mode} items={settings.modeItems} onSelect={settings.onModeSelect} />
      <AnchoredMenu of={effort} items={settings.effortItems} onSelect={settings.onEffortSelect} />
      <AccountMenu
        of={account}
        choice={settings.accounts}
        rows={settings.accountUsage}
        onSelect={settings.onAccountSelect}
      />
    </View>
  );
}
