// spec/15 § Chat detail — the ONE tool-call box, the same as web's
// `ToolDisclosure` (spec/14 ## Main chat panel — Tool calls): an icon that is the
// call's state (green tick done, orange dot working, red alert failed), a plain
// sentence of what happened, where it came from underneath and the time on the
// right. Tapping opens the detail. Every tool call, run and hand-off row is
// drawn by this.

import * as React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check, CircleAlert } from 'lucide-react-native';
import { fonts, radii, space, textMin, typography, useTheme } from '../lib/theme';

export type ToolBoxState = 'done' | 'working' | 'failed';

/** The clock time on the right of a box: when the call began, 24-hour. */
export function boxTime(at: number | undefined): string | undefined {
  if (at === undefined) return undefined;
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function StateIcon({ state }: { state: ToolBoxState }): React.ReactElement {
  const colors = useTheme();
  const tint =
    state === 'working'
      ? colors.waitingTint
      : state === 'failed'
        ? colors.diffDel
        : colors.accentTint;
  return (
    <View
      testID="tool-icon"
      accessibilityLabel={state}
      style={{
        width: 28,
        height: 28,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint,
      }}
    >
      {state === 'done' ? (
        <Check size={16} color={colors.leaf} strokeWidth={2.4} />
      ) : state === 'failed' ? (
        <CircleAlert size={16} color={colors.red} strokeWidth={2.2} />
      ) : (
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.waiting }} />
      )}
    </View>
  );
}

export function ToolBox({
  testID,
  state,
  summary,
  source,
  time,
  right,
  extra,
  children,
  defaultOpen = false,
  onLongPress,
  accessibilityLabel,
}: {
  testID?: string;
  /** The icon. Omit for a row with none. */
  state?: ToolBoxState;
  /** The plain sentence. */
  summary: string;
  /** Where the call came from, under the sentence. */
  source?: string;
  /** Clock time on the right. */
  time?: string | undefined;
  /** Replaces the time: a running call's clock, a cancel button. */
  right?: React.ReactNode;
  /** Always visible under the header, open or not (a link that is the point of the row). */
  extra?: React.ReactNode;
  /** The detail a tap opens. */
  children?: React.ReactNode;
  defaultOpen?: boolean;
  onLongPress?: () => void;
  accessibilityLabel?: string;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: colors.paperRaised,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.divider,
        marginBottom: space.sm,
        maxWidth: '100%',
      }}
    >
      <Pressable
        testID={testID ? `${testID}-summary` : undefined}
        onPress={() => setOpen((v) => !v)}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={
          accessibilityLabel ?? `${summary} — tap to ${open ? 'collapse' : 'expand'}`
        }
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          paddingHorizontal: space.md,
          paddingVertical: 10,
          minHeight: 48,
        }}
      >
        {state ? <StateIcon state={state} /> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            style={{
              ...typography.body,
              fontFamily: fonts.bodyMedium,
              lineHeight: 22,
              color: colors.ink,
            }}
            numberOfLines={1}
          >
            {summary}
          </Text>
          {source !== undefined ? (
            <Text
              testID="tool-source"
              style={{ fontSize: textMin, lineHeight: 18, color: colors.ink3 }}
              numberOfLines={1}
            >
              {source}
            </Text>
          ) : null}
        </View>
        {right ??
          (time !== undefined ? (
            <Text
              testID="tool-time"
              style={{ fontSize: textMin, color: colors.ink3, fontVariant: ['tabular-nums'] }}
            >
              {time}
            </Text>
          ) : null)}
      </Pressable>
      {extra}
      {open && children ? (
        <View style={{ paddingHorizontal: space.md, paddingBottom: space.sm }}>{children}</View>
      ) : null}
    </View>
  );
}
