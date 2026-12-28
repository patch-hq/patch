// A host and folder chosen from the folder sheet: where the work runs, and where a check runs when
// that is somewhere else.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { hostNameOf, useHostName, usePresenceStore } from '@patch/client';
import { folderName } from '@patch/wire';
import { useRosterRows } from '../../stores/rosterIndex';
import { useFolderStore } from '../../stores/folderStore';
import { buildRecentFolders } from '../../lib/folderPicker';
import { fieldHeight, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { FolderPickerSheet } from '../FolderPickerSheet';

export function FolderButton({
  hostId,
  folder,
  onPick,
  testID,
}: {
  hostId: string;
  folder: string;
  onPick: (hostId: string, folder: string) => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  const chats = useRosterRows();
  const hostFolders = useFolderStore((s) => s.byHost);
  const hosts = usePresenceStore((s) => s.hosts);
  const recents = React.useMemo(() => buildRecentFolders(chats, hostFolders), [chats, hostFolders]);
  const pickerHosts = React.useMemo(
    () =>
      Object.values(hosts)
        .flatMap((h) => {
          const name = hostNameOf(h);
          return name === null ? [] : [{ hostId: h.hostId, name, online: h.online }];
        })
        .sort((x, y) => x.name.localeCompare(y.name)),
    [hosts],
  );
  const host = useHostName(hostId);
  return (
    <>
      <Pressable
        testID={testID}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space.xs,
          paddingHorizontal: space.md,
          minHeight: fieldHeight,
          paddingVertical: space.sm,
          borderRadius: radii.radius,
          borderWidth: 1,
          borderColor: colors.divider,
          backgroundColor: pressed ? colors.accentTint : colors.paperRaised,
        })}
      >
        <Text numberOfLines={1} style={{ ...typography.body, flexShrink: 1, color: colors.ink }}>
          {folder === '' ? 'Choose a folder…' : folderName(folder)}
          {folder !== '' && host !== null ? (
            <Text style={{ color: colors.ink3, fontSize: textMin }}>{`  ${host}`}</Text>
          ) : null}
        </Text>
        <ChevronDown size={14} color={colors.ink3} />
      </Pressable>
      <FolderPickerSheet
        visible={open}
        recents={recents}
        hosts={pickerHosts}
        currentHostId={hostId || null}
        selected={hostId && folder ? { hostId, folder } : null}
        onPick={(id, picked) => {
          // An offline host is listed as offline and cannot be chosen.
          if (hosts[id]?.online === false) return;
          onPick(id, picked);
          setOpen(false);
        }}
        onDismiss={() => setOpen(false)}
      />
    </>
  );
}
