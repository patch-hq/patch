// The "Folder not trusted" chip under the chat header, with its Trust action (spec/04 § Folder trust).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ShieldAlert } from 'lucide-react-native';
import { trustChatFolder, type ChatRow } from '@patch/client';
import { fonts, radii, space, textMin, useTheme } from '../../lib/theme';

export function FolderTrustChip({ row }: { row: ChatRow | undefined }): React.ReactElement | null {
  const colors = useTheme();
  const [pending, setPending] = React.useState<string | null>(null);
  if (row?.folderUntrusted !== true) return null;
  const busy = pending === row.chatId;
  const trust = (): void => {
    setPending(row.chatId);
    void trustChatFolder(row.chatId).finally(() => setPending(null));
  };
  const text = { fontSize: textMin, fontFamily: fonts.bodyBold };
  return (
    <View
      testID="folder-trust-chip"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: space.sm,
        marginHorizontal: space.md,
        marginBottom: space.xs,
        paddingLeft: space.sm,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.bgElevated,
      }}
    >
      <ShieldAlert size={14} color={colors.waiting} />
      <Text style={{ ...text, color: colors.waiting }}>Folder not trusted</Text>
      <Pressable
        testID="folder-trust"
        accessibilityRole="button"
        accessibilityLabel="Trust folder"
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={trust}
        hitSlop={space.sm}
        style={{
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderLeftWidth: 1,
          borderLeftColor: colors.divider,
        }}
      >
        <Text style={{ ...text, color: busy ? colors.ink3 : colors.ink }}>
          {busy ? 'Trusting…' : 'Trust'}
        </Text>
      </Pressable>
    </View>
  );
}
