import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { formatGoalDuration, goalOrdinal, type SystemLineOf } from '@patch/wire';
import { describeLine } from '@patch/wire/rows';
import { FORMAT } from '../chat/timeline/lineIcons';
import { JudgeSheet } from './JudgeSheet';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

type Line = SystemLineOf<'goal'>;

function Complete({ line, all }: { line: Line; all: boolean }): React.ReactElement {
  const colors = useTheme();
  const ink = all ? colors.onAccent : colors.leafSoft;
  return (
    <View
      testID={all ? 'goal-all-complete' : 'goal-complete'}
      style={{
        borderRadius: radii.lg,
        borderWidth: 1.5,
        borderColor: colors.leaf,
        backgroundColor: all ? colors.leaf : colors.accentTint,
        paddingVertical: space.md,
        paddingHorizontal: space.lg,
        marginVertical: space.sm,
        gap: space.xs,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: radii.pill,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: all ? colors.onAccent : colors.leaf,
          }}
        >
          <Check size={14} color={all ? colors.leaf : colors.onAccent} />
        </View>
        <Text style={{ ...typography.rowTitle, flex: 1, color: ink }}>
          {all ? 'All goals complete' : `${goalOrdinal(line)} complete`}
        </Text>
      </View>
      {all && line.last ? (
        <Text style={{ ...typography.secondary, color: ink, marginLeft: 32 }}>
          {`${line.last.goals} ${line.last.goals === 1 ? 'goal' : 'goals'} · ${formatGoalDuration(line.last.elapsedMs)}`}
        </Text>
      ) : (
        <>
          <Text style={{ ...typography.secondary, color: colors.ink2, marginLeft: 32 }}>
            {line.title}
          </Text>
          {line.items?.map((item, i) => (
            <Text
              key={i}
              style={{ ...typography.secondary, color: colors.ink2, marginLeft: 32 }}
            >{`✓  ${item}`}</Text>
          ))}
        </>
      )}
    </View>
  );
}

/** A goal line with a design of its own: the start line, a judged check, or a completion card. */
export function GoalLine({ line, chatId }: { line: Line; chatId: string }): React.ReactElement {
  const colors = useTheme();
  const [judging, setJudging] = React.useState(false);
  if (line.kind === 'started') {
    return (
      <View
        testID="goal-start"
        style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}
      >
        <View
          style={{
            backgroundColor: colors.accentTint,
            borderRadius: radii.sm,
            paddingHorizontal: space.sm,
          }}
        >
          <Text style={{ fontSize: textMin, fontFamily: fonts.bodyBold, color: colors.leafSoft }}>
            {goalOrdinal(line)}
          </Text>
        </View>
        <Text style={{ ...typography.secondary, flex: 1, color: colors.ink }}>{line.title}</Text>
      </View>
    );
  }
  if (line.kind === 'met') {
    return (
      <>
        <Complete line={line} all={false} />
        {line.last ? <Complete line={line} all /> : null}
      </>
    );
  }
  const view = describeLine(line, FORMAT);
  const text = view.body && 'text' in view.body ? view.body.text : '';
  const bad = view.tone === 'bad';
  return (
    <View testID="goal-check" style={{ gap: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <View
          style={{
            backgroundColor: bad ? colors.dangerTint : colors.bgSoft,
            borderRadius: radii.sm,
            paddingHorizontal: space.sm,
          }}
        >
          <Text
            style={{
              fontSize: textMin,
              fontFamily: fonts.bodyBold,
              color: bad ? colors.red : colors.ink2,
            }}
          >
            {view.label}
          </Text>
        </View>
        <View style={{ flex: 1 }} />
        {line.judgeChatId ? (
          <Pressable
            testID="goal-judge-open"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => setJudging(true)}
          >
            <Text
              style={{
                ...typography.secondary,
                color: colors.leaf,
                textDecorationLine: 'underline',
              }}
            >
              Open
            </Text>
          </Pressable>
        ) : null}
      </View>
      {judging && line.judgeChatId ? (
        <JudgeSheet
          chatId={chatId}
          judgeChatId={line.judgeChatId}
          onClose={() => setJudging(false)}
        />
      ) : null}
      <Text style={{ ...typography.secondary, color: colors.ink }}>
        {line.verdict === 'not_complete' ? `“${text}”` : text}
      </Text>
    </View>
  );
}
