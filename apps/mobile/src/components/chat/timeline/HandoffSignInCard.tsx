// HandoffSignInCard — the browser hand-off, in the transcript (spec/15 § Chat detail). When the agent asks the
// person to sign in, the card sits at the end of the live transcript: the site, one line saying why, Open browser
// and Done. It reads the same hand-off state as the live card and sends the same actions.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useBrowserHandoffStore } from '../../../stores/browserHandoffStore';
import { driveState, siteOf, viewedTab } from '../../../lib/browserHandoff';
import { sendDone } from '../../../lib/browserView';
import { fonts, radii, space, useTheme } from '../../../lib/theme';

export function HandoffSignInCard({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const handoff = useBrowserHandoffStore((s) => s.handoffs[chatId]);
  const frame = useBrowserHandoffStore((s) => s.frames[chatId]);
  const status = useBrowserHandoffStore((s) => s.status[chatId]);
  const setView = useBrowserHandoffStore((s) => s.setView);
  if (!handoff) return null;
  const tabId = viewedTab(handoff, frame, status);
  if (driveState(handoff, status, tabId) !== 'needs') return null;
  const site = siteOf(status?.tabs.find((t) => t.tabId === tabId)?.url ?? frame?.url ?? '');
  const button = {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  return (
    <View
      testID="signin-card"
      accessibilityRole="none"
      accessibilityLabel="Sign in needed"
      style={{
        marginHorizontal: space.lg,
        marginVertical: space.sm,
        padding: 14,
        gap: space.sm,
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.lg,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 9,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.permissionTint,
          }}
        >
          <Text style={{ color: colors.permission, fontWeight: '700' }}>
            {(site[0] ?? '·').toUpperCase()}
          </Text>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            testID="signin-site"
            numberOfLines={1}
            style={{ color: colors.ink, fontFamily: fonts.bodyMedium }}
          >
            {site}
          </Text>
          <Text testID="signin-reason" style={{ color: colors.ink3, fontSize: 14 }}>
            {handoff.reason}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.xs }}>
        <Pressable
          testID="signin-open"
          accessibilityRole="button"
          onPress={() => setView(chatId, 'open')}
          style={{ ...button, backgroundColor: colors.leaf, borderColor: colors.leaf }}
        >
          <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyMedium }}>Open browser</Text>
        </Pressable>
        <Pressable
          testID="signin-done"
          accessibilityRole="button"
          onPress={() => sendDone(chatId, handoff.handoffId, 'done')}
          style={{ ...button, borderColor: colors.divider }}
        >
          <Text style={{ color: colors.ink, fontFamily: fonts.bodyMedium }}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}
