// The one tool-call row (spec/14 ## Main chat panel — Tool calls): an icon that is the call's state,
// a plain sentence of what happened, where it came from underneath and the time on the right.
// Tapping opens the detail beneath it. Every tool call, run and hand-off is drawn by this; it sits
// in a Group, its own when it stands alone.

import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Check, CircleAlert } from 'lucide-react-native';
import { space, useTheme } from '../lib/theme';
import { Group } from './ui/Group';
import { Row } from './ui/Row';
import { Spinner } from './ui/Spinner';
import { StateChip } from './ui/StateChip';

export type ToolBoxState = 'done' | 'working' | 'failed';

/** Set by a Group that already holds the rows, so a row does not wrap itself in another. */
export const InToolGroup = React.createContext(false);

/** The clock time on the right of a row: when the call began, 24-hour. */
export function boxTime(at: number | undefined): string | undefined {
  if (at === undefined) return undefined;
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The check, alert or spinner that is a tool row's state. */
export function StateGlyph({ state }: { state: ToolBoxState }): React.ReactElement {
  const colors = useTheme();
  return (
    <View testID="tool-icon" accessibilityLabel={state}>
      {state === 'done' ? (
        <Check size={16} color={colors.leaf} strokeWidth={2.4} />
      ) : state === 'failed' ? (
        <CircleAlert size={16} color={colors.red} strokeWidth={2.2} />
      ) : (
        <Spinner size={16} color={colors.waiting} />
      )}
    </View>
  );
}

/** A result body that can be long scrolls inside the row rather than stretching the transcript. */
const DETAIL_MAX_HEIGHT = 320;

export function ToolBox({
  testID,
  state,
  summary,
  source,
  time,
  right,
  extra,
  glance,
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
  /** Stands in for the detail while the box is closed; `expand` opens the box. */
  glance?: (expand: () => void) => React.ReactNode;
  /** The detail a tap opens. */
  children?: React.ReactNode;
  defaultOpen?: boolean;
  onLongPress?: () => void;
  accessibilityLabel?: string;
}): React.ReactElement {
  const colors = useTheme();
  const grouped = React.useContext(InToolGroup);
  const [open, setOpen] = React.useState(defaultOpen);
  const row = (
    <View testID={testID} style={{ backgroundColor: colors.paperRaised }}>
      <Row
        dense
        testID={testID ? `${testID}-summary` : undefined}
        onPress={() => setOpen((v) => !v)}
        onLongPress={onLongPress}
        accessibilityLabel={
          accessibilityLabel ?? `${summary} — tap to ${open ? 'collapse' : 'expand'}`
        }
        accessibilityState={{ expanded: open }}
        leading={state ? <StateGlyph state={state} /> : undefined}
        title={summary}
        subtitle={source}
        subtitleTestID="tool-source"
        right={
          right ??
          (time !== undefined ? (
            <StateChip tone="quiet" testID="tool-time">
              {time}
            </StateChip>
          ) : undefined)
        }
      />
      {extra}
      {open ? null : glance?.(() => setOpen(true))}
      {open && children ? <ScrollDetail>{children}</ScrollDetail> : null}
    </View>
  );
  return grouped ? row : <Group style={{ marginBottom: space.sm }}>{row}</Group>;
}

function ScrollDetail({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <View
      style={{
        maxHeight: DETAIL_MAX_HEIGHT,
        paddingHorizontal: space.md + 2,
        paddingBottom: space.sm,
      }}
    >
      <ScrollView nestedScrollEnabled>{children}</ScrollView>
    </View>
  );
}
