import React from 'react';
import { Text, View } from 'react-native';
import { useBrowserHandoffStore } from '@patch/client';
import { driveState, siteOf, viewedTab } from '../../../lib/browserHandoff';
import { sendDone } from '../../../lib/browserView';
import { space, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { useBrowserViewStore } from '../../../stores/browserViewStore';

/** The browser hand-off at the end of the live transcript: the site, why, Open browser and Done. Reads and sends what the live card does. */
export function HandoffSignInCard({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const handoff = useBrowserHandoffStore((s) => s.handoffs[chatId]);
  const frame = useBrowserHandoffStore((s) => s.frames[chatId]);
  const status = useBrowserHandoffStore((s) => s.status[chatId]);
  const setView = useBrowserViewStore((s) => s.setView);
  if (!handoff) return null;
  const tabId = viewedTab(handoff, frame, status);
  if (driveState(handoff, status, tabId) !== 'needs') return null;
  const site = siteOf(status?.tabs.find((t) => t.tabId === tabId)?.url ?? frame?.url ?? '');
  return (
    <Group testID="signin-card" style={{ marginHorizontal: space.lg, marginVertical: space.sm }}>
      <View accessibilityRole="none" accessibilityLabel="Sign in needed">
        <Row
          leading={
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
          }
          title={site}
          titleTestID="signin-site"
          subtitle={handoff.reason}
          subtitleTestID="signin-reason"
        />
      </View>
      <Row
        testID="signin-open"
        title="Open browser"
        titleColor={colors.leafSoft}
        onPress={() => setView(chatId, 'open')}
      />
      <Row
        testID="signin-done"
        title="Done"
        onPress={() => sendDone(chatId, handoff.handoffId, 'done')}
      />
    </Group>
  );
}
