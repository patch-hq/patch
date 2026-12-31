import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';
import { goalLineIsEvent } from '@patch/wire';
import { describeLine, type DescribableLine, type LineBody } from '@patch/wire/rows';
import { space, typography, useTheme } from '../../../lib/theme';
import { type ChatEventEntry } from '@patch/client';
import { LinkedText } from '../../markdown/LinkedText';
import { ChatMarkdown } from '../../ChatMarkdown';
import { FORMAT, ICONS } from './lineIcons';
import { useLineActions } from './useLineActions';
import { GoalLine } from '../../goal/GoalLine';

function Body({ body }: { body: LineBody }): React.ReactElement {
  const colors = useTheme();
  if (body.format === 'markdown') return <ChatMarkdown content={body.text} color={colors.ink2} />;
  const text =
    body.format === 'figures'
      ? body.rows.map(([label, value]) => `${label}: ${value}`).join('\n')
      : body.text;
  return (
    <LinkedText
      selectable
      style={{
        ...(body.format === 'text' ? typography.code : typography.meta),
        color: colors.ink2,
      }}
      text={text}
    />
  );
}

/** One line of the chat's record: a goal event has its own design, anything else is one quiet row. */
export function LineRow(props: {
  entry: ChatEventEntry;
  line: DescribableLine;
  chatId: string;
}): React.ReactElement {
  const { line } = props;
  return line.type === 'goal' && goalLineIsEvent(line) ? (
    <GoalLine line={line} />
  ) : (
    <QuietLine {...props} />
  );
}

/** One quiet line: an icon, a label, a detail, and a body that opens under it. */
function QuietLine({
  entry,
  line,
  chatId,
}: {
  entry: ChatEventEntry;
  line: DescribableLine;
  chatId: string;
}): React.ReactElement {
  const colors = useTheme();
  const view = describeLine(line, FORMAT);
  const actions = useLineActions(entry, chatId);
  const [open, setOpen] = React.useState(false);
  const Icon = ICONS[view.icon];
  const toneColor =
    view.tone === 'ok'
      ? colors.leaf
      : view.tone === 'warn'
        ? colors.waiting
        : view.tone === 'bad'
          ? colors.red
          : colors.ink3;
  const Chevron = open ? ChevronDown : ChevronRight;
  const main = (
    <>
      <View style={{ marginTop: 3 }}>
        <Icon size={17} color={toneColor} strokeWidth={1.75} />
      </View>
      <Text style={{ flexShrink: 1, fontSize: 15, lineHeight: 24, color: colors.ink3 }}>
        <Text
          style={{ color: view.tone === 'ok' || view.tone === 'bad' ? toneColor : colors.ink2 }}
        >
          {view.label}
        </Text>
        {view.detail !== undefined ? `  ${view.detail}` : ''}
      </Text>
      {view.body ? (
        <View style={{ marginTop: 5 }}>
          <Chevron size={13} color={colors.ink3} />
        </View>
      ) : null}
    </>
  );
  const row = { flexDirection: 'row', alignItems: 'flex-start', gap: 9, flexShrink: 1 } as const;
  return (
    <View testID={`line-${line.type}`} style={{ paddingVertical: 1 }}>
      <View
        style={{ flexDirection: 'row', alignItems: 'flex-start', flexWrap: 'wrap', gap: space.sm }}
      >
        {view.body ? (
          <Pressable
            testID={`line-${line.type}-toggle`}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`${view.label} — tap to ${open ? 'collapse' : 'expand'}`}
            onPress={() => setOpen((v) => !v)}
            style={row}
          >
            {main}
          </Pressable>
        ) : (
          <View style={row}>{main}</View>
        )}
        {actions.map((a) => (
          <Pressable
            key={a.testID}
            testID={a.testID}
            accessibilityRole="button"
            disabled={a.disabled ?? false}
            onPress={a.onPress}
          >
            <Text
              style={{
                fontSize: 15,
                lineHeight: 24,
                color: colors.ink,
                textDecorationLine: 'underline',
              }}
            >
              {a.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {view.body && open ? (
        <View
          testID={`line-${line.type}-body`}
          style={{ marginLeft: 26, marginTop: 2, marginBottom: 6 }}
        >
          <Body body={view.body} />
        </View>
      ) : null}
    </View>
  );
}
