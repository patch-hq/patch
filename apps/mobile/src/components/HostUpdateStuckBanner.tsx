// A host whose update has been held or failing for a while (spec/15 § Host
// update stuck). Stays up on the Chats tab until the host is on the new build;
// tapping opens that host. Not dismissible.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { hostIssues, issueLine } from '@patch/wire';
import { usePresenceStore } from '../stores/presenceStore';
import { radii, space, typography, useTheme } from '../lib/theme';

export function HostUpdateStuckBanner(): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const hosts = usePresenceStore((s) => s.hosts);
  const sick = Object.values(hosts).filter(
    (h) => h.online && h.host && hostIssues(h.host).length > 0,
  );
  if (sick.length === 0) return null;
  return (
    <>
      {sick.map((h) => {
        const report = h.host;
        if (!report) return null;
        const text = `${report.hostName}: ${hostIssues(report).map(issueLine).join('. ')}`;
        return (
          <Pressable
            key={h.hostId}
            testID={`host-stuck-banner-${h.hostId}`}
            accessibilityRole="button"
            accessibilityLabel={text}
            onPress={() =>
              router.push({
                pathname: '/settings/[page]',
                params: { page: 'hosts', hostId: h.hostId },
              })
            }
            style={{
              backgroundColor: colors.accentTint,
              borderColor: colors.leaf,
              borderWidth: 1,
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              borderRadius: radii.md,
              margin: space.sm,
            }}
          >
            <Text style={{ color: colors.leafSoft, ...typography.meta }}>{text}</Text>
          </Pressable>
        );
      })}
    </>
  );
}
