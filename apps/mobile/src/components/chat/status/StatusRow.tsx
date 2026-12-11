import React, { type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { fonts, space, typography, useTheme } from '../../../lib/theme';
import { Row } from '../../ui/Row';
import { Spinner } from '../../ui/Spinner';
import type { StatusAction, StatusItem } from './types';

function ActionText({
  item,
  action,
  tone,
  onDone,
}: {
  item: StatusItem;
  action: StatusAction;
  tone: string;
  onDone?: () => void;
}): ReactElement {
  return (
    <Pressable
      testID={`${item.testID ?? item.id}-${action.id}`}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      onPress={() => {
        action.onPress();
        onDone?.();
      }}
      hitSlop={8}
    >
      <Text
        style={{ color: tone, fontSize: typography.meta.fontSize, fontFamily: fonts.bodyMedium }}
      >
        {action.label}
      </Text>
    </Pressable>
  );
}

/** One thing in the status sheet: a row, with its detail and buttons underneath when expanded. */
export function StatusRow({
  item,
  now,
  expanded,
  onToggle,
  onClose,
}: {
  item: StatusItem;
  now: number;
  expanded: boolean;
  onToggle: () => void;
  onClose: () => void;
}): ReactElement {
  const colors = useTheme();
  const Icon = item.icon;
  const hasDetail = item.detail !== undefined;
  const inline = hasDetail ? [] : (item.actions ?? []);
  const interactive = item.onPress !== undefined || hasDetail;
  const press = (): void => {
    if (item.onPress) {
      item.onPress();
      // A row that navigates leaves the sheet; one that expands in place (the browser) stays.
      if (!hasDetail) onClose();
    } else onToggle();
  };
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const kind = [item.kind, item.kindNote?.(now)].filter((x) => x).join(' · ');
  return (
    <View testID={item.testID ?? `status-row-${item.id}`}>
      <Row
        testID={`${item.testID ?? item.id}-open`}
        accessibilityLabel={item.summary}
        onPress={interactive ? press : undefined}
        leading={
          item.tier === 'running' && item.ended !== true ? (
            <Spinner color={colors.leaf} size={18} />
          ) : (
            <Icon size={18} color={item.warn ? colors.amber : colors.ink3} />
          )
        }
        title={
          <Text
            style={{
              fontFamily: item.mono ? fonts.mono : fonts.bodyMedium,
              textDecorationLine: item.ended ? 'line-through' : 'none',
            }}
          >
            {item.summary}
          </Text>
        }
        titleLines={item.titleLines ?? 1}
        titleColor={item.ended ? colors.ink3 : colors.ink}
        subtitle={kind || undefined}
        right={
          <>
            {item.clock ? (
              <Text
                style={{ ...typography.meta, color: colors.ink3, fontVariant: ['tabular-nums'] }}
              >
                {item.clock(now)}
              </Text>
            ) : null}
            {inline.map((a) => (
              <ActionText
                key={a.id}
                item={item}
                action={a}
                tone={a.danger ? colors.red : colors.leaf}
              />
            ))}
            {hasDetail ? <Chevron size={16} color={colors.ink3} /> : null}
          </>
        }
      />
      {hasDetail && expanded ? (
        <View
          style={{
            backgroundColor: colors.paperRaised,
            paddingHorizontal: space.md + 2,
            paddingBottom: space.md,
            gap: space.sm,
          }}
        >
          {item.detail}
          {item.actions && item.actions.length > 0 ? (
            <View style={{ flexDirection: 'row', gap: space.lg }}>
              {item.actions.map((a) => (
                <ActionText
                  key={a.id}
                  item={item}
                  action={a}
                  tone={a.danger ? colors.red : colors.ink}
                  onDone={a.id === 'stop' ? undefined : onClose}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
