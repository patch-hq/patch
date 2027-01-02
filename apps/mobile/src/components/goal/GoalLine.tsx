import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { count, formatGoalDuration, goalOrdinal, type SystemLineOf } from '@patch/wire';
import { describeLine } from '@patch/wire/rows';
import { FORMAT } from '../chat/timeline/lineIcons';
import { useRouter, type Href } from 'expo-router';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

type Line = SystemLineOf<'goal'>;

/** A finished step, or the whole goal once the last one is: one card either way. */
function Complete({ line }: { line: Line }): React.ReactElement {
  const { last } = line;
  const all = last !== undefined;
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
          {all ? 'Goal complete' : `${goalOrdinal(line)} done`}
        </Text>
      </View>
      <Text style={{ ...typography.secondary, color: all ? ink : colors.ink2, marginLeft: 32 }}>
        {last
          ? `${count(last.goals, 'step', 'steps')}, ${formatGoalDuration(last.elapsedMs)}`
          : line.title}
      </Text>
    </View>
  );
}

/** A goal line with a design of its own: the start line, a judged check, or a completion card. */
export function GoalLine({ line }: { line: Line }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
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
  if (line.kind === 'met') return <Complete line={line} />;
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
        {line.judgeChatId && line.verdict === 'not_complete' ? (
          <Pressable
            testID="goal-judge-open"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => router.push(`/chats/${line.judgeChatId}` as Href)}
          >
            <Text
              style={{
                ...typography.secondary,
                color: colors.leaf,
                textDecorationLine: 'underline',
              }}
            >
              View review
            </Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={{ ...typography.secondary, color: colors.ink }}>{text}</Text>
    </View>
  );
}
