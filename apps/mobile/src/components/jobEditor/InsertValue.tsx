// "Insert value": the values a prompt can use for this job, grouped, each with a live sample from the
// last request or the last test of the check. It opens as a sheet.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Braces } from 'lucide-react-native';
import { insertValue, insertValues, type TextEdit, type ValueItem } from '@patch/client';
import { radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { ToggleSwitch } from '../settings/ui';
import { Sheet } from '../ui/Sheet';
import { SmallButton } from './fields';
import { useForm } from './formContext';

export function useValueGroups(): ReturnType<typeof insertValues> {
  const { draft, last, test, ctx } = useForm();
  return React.useMemo(
    () =>
      insertValues({
        trigger: draft.trigger,
        gate: draft.gate,
        ...(last ? { last } : {}),
        ...(test.stdout !== null ? { test: { stdout: test.stdout } } : {}),
        ...(ctx.now !== undefined ? { now: ctx.now } : {}),
        zone: ctx.zone,
      }),
    [draft.trigger, draft.gate, last, test.stdout, ctx.now, ctx.zone],
  );
}

export function InsertValueSheet({
  onPick,
  onClose,
}: {
  onPick: (item: ValueItem, skipIfEmpty: boolean) => void;
  onClose: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const groups = useValueGroups();
  const [skip, setSkip] = React.useState(false);
  return (
    <Sheet testID="insert-value" scroll={false} onClose={onClose}>
      <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled">
        {groups.map((g) => (
          <View key={g.title} style={{ marginBottom: space.md }}>
            <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
              {g.title}
            </Text>
            {g.items.length === 0 ? (
              <Text style={{ ...typography.meta, color: colors.ink3 }}>Nothing sent yet</Text>
            ) : null}
            {g.items.map((item) => (
              <Pressable
                key={item.name}
                testID={`insert-value-${item.name}`}
                onPress={() => onPick(item, skip)}
                style={({ pressed }) => ({
                  paddingVertical: space.sm,
                  paddingHorizontal: space.sm,
                  borderRadius: radii.radius,
                  backgroundColor: pressed ? colors.accentTint : 'transparent',
                })}
              >
                <Text style={{ ...typography.body, color: colors.ink }}>{item.label}</Text>
                {item.sample !== null ? (
                  <Text
                    numberOfLines={1}
                    style={{ ...typography.meta, color: colors.ink3, fontSize: textMin }}
                  >
                    {item.sample}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.md,
          borderTopWidth: 1,
          borderColor: colors.lineSoft,
          paddingTop: space.md,
        }}
      >
        <ToggleSwitch
          label="Skip the line if it is empty"
          value={skip}
          onChange={setSkip}
          testID="insert-value-skip"
        />
        <Text style={{ ...typography.secondary, color: colors.ink2 }}>
          Skip the line if it is empty
        </Text>
      </View>
    </Sheet>
  );
}

/** The button and its sheet, for a box whose text it appends to (a template "for each" key). */
export function InsertValueButton({
  text,
  onChange,
  testID,
}: {
  text: string;
  onChange: (text: string) => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <SmallButton
        label="Insert value"
        testID={testID}
        onPress={() => setOpen(true)}
        icon={<Braces size={14} color={colors.ink} />}
      />
      {open ? (
        <InsertValueSheet
          onClose={() => setOpen(false)}
          onPick={(item, skip) => {
            const edit: TextEdit = insertValue(
              text,
              { start: text.length, end: text.length },
              item,
              skip,
            );
            onChange(edit.text);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
