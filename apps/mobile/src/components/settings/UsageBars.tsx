// An account's limit windows as bars: label, fill and figure. Which windows
// are drawn, and in which colour, is decided in @patch/wire (accountRowView.ts).
// When a window resets is left off on the phone, as the design does.

import React from 'react';
import { Text, View } from 'react-native';
import { barTone, visibleWindows, type RowUsage } from '@patch/wire';
import { space, typography, useTheme } from '../../lib/theme';
import { SCOPE_LABEL, formatUtilization, type UsageScope } from '@patch/client';
import { formatReadAt } from '../../lib/usage';
import { Muted } from './ui';

export function UsageBars({
  usage,
  windows,
  testID,
}: {
  usage: (RowUsage & { at?: number }) | undefined;
  windows: readonly UsageScope[];
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const fill = { ok: colors.leaf, warn: colors.waiting, blocked: colors.red };
  if (usage === undefined) {
    return (
      <View testID={testID} style={{ marginTop: space.xs }}>
        <Muted testID={`${testID}-empty`}>Usage not read yet</Muted>
      </View>
    );
  }
  const readAt = formatReadAt(usage.at);
  return (
    <View testID={testID} style={{ marginTop: space.xs, gap: space.xs }}>
      {visibleWindows(usage, windows).map(({ scope, window }) => {
        const tone = window === undefined ? 'ok' : barTone(scope, window);
        return (
          <View
            key={scope}
            testID={`${testID}-${scope}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
          >
            <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3, width: 96 }}>
              {SCOPE_LABEL[scope]}
            </Text>
            <View
              style={{
                flex: 1,
                height: 5,
                borderRadius: 3,
                backgroundColor: colors.bgSoft,
                overflow: 'hidden',
              }}
            >
              <View
                style={{
                  width: `${Math.min(100, Math.round((window?.utilization ?? 0) * 100))}%`,
                  height: 5,
                  backgroundColor: fill[tone],
                }}
              />
            </View>
            <Text
              style={{
                ...typography.meta,
                color: tone === 'blocked' ? colors.red : colors.ink3,
                minWidth: 40,
                textAlign: 'right',
              }}
            >
              {window === undefined ? '–' : formatUtilization(window)}
              {tone === 'blocked' ? ' · blocked' : ''}
            </Text>
          </View>
        );
      })}
      {readAt ? <Muted>{readAt}</Muted> : null}
    </View>
  );
}
