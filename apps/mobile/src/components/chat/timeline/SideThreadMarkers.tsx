import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { openExistingSideThread } from '../../../lib/sideThreadActions';
import { radii, space, textMin, useTheme } from '../../../lib/theme';
import { useChatStore } from '../../../stores/chatStore';
import { useRouter } from 'expo-router';

// spec/15 § Side threads screen — "IN THE MAIN CHAT" marker under a message that has side threads forked from it.
export function SideThreadMarkers({
  chatId,
  seq,
}: {
  chatId: string;
  seq: number;
}): React.ReactElement | null {
  // Every message row mounts one of these, so it must not subscribe to a whole store map (replaced on
  // every event batch): subscribe to a primitive and read the rest only once there are side threads.
  const hasHere = useChatStore((s) =>
    (s.branchGraphs[chatId]?.branches ?? []).some((b) => b.sideThread && b.forkFromSeq === seq),
  );
  if (!hasHere) return null;
  return <SideThreadMarkerRows chatId={chatId} seq={seq} />;
}

function SideThreadMarkerRows({
  chatId,
  seq,
}: {
  chatId: string;
  seq: number;
}): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const branches = useChatStore((s) => s.branchGraphs[chatId]?.branches);
  const sideThreadPermissions = useChatStore((s) => s.sideThreadPermissions);
  const here = (branches ?? []).filter((b) => b.sideThread && b.forkFromSeq === seq);
  if (here.length === 0) return null;
  return (
    <>
      {here.map((b) => {
        const needsYou = (sideThreadPermissions[`${chatId}::${b.branchId}`]?.length ?? 0) > 0;
        const status = needsYou ? 'needs you' : b.running ? 'running' : null;
        // No distinct "awaiting permission" hue on mobile: both active states use the waiting dot, told apart by the label.
        const dotColor = needsYou || b.running ? colors.waiting : colors.ink3;
        return (
          <Pressable
            key={b.branchId}
            testID={`side-thread-marker-${b.branchId}`}
            onPress={() => {
              openExistingSideThread(chatId, b.branchId);
              router.push(`/chats/${chatId}/threads`);
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              alignSelf: 'flex-start',
              gap: space.xs,
              marginTop: space.xs,
              paddingHorizontal: space.md,
              paddingVertical: space.xs,
              borderRadius: radii.pill,
              backgroundColor: colors.accentTint,
            }}
          >
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }} />
            <Text style={{ fontSize: textMin, color: colors.leafSoft }}>
              {`Side thread${status ? ` · ${status}` : ''}`}
            </Text>
          </Pressable>
        );
      })}
    </>
  );
}
