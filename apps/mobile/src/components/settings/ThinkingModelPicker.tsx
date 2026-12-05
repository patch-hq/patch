// The Local voice agent's Thinking model on the phone (spec/14 § Voice): one
// dropdown, like every other choice on the page, its list grouped by provider.
// A provider with a key lists its recommended models first and then the rest of
// its list; one without a key is a single line under the dropdown that opens
// Settings → Connected services.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  localModelLabel,
  type LocalModelChoice,
  type LocalModelGroup,
  type LocalModelProvider,
} from '@patch/wire/audio';
import { space, typography, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';

/** One option's id in the dropdown: a model id is only unique within its provider. */
const optionId = (m: { provider: string; id: string }): string => `${m.provider}/${m.id}`;

const labelOf = (m: LocalModelChoice): string =>
  m.unavailable === undefined ? m.label : `${m.label} (unavailable)`;

export function ThinkingModelPicker({
  groups,
  chosen,
  disabled,
  onSelect,
}: {
  groups: LocalModelGroup[];
  chosen: { provider: string; id: string };
  disabled: boolean;
  onSelect: (m: LocalModelChoice) => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const models = groups.flatMap((g) =>
    // A provider without its key or sign-in offers nothing to pick; only the stored choice stays.
    [...g.recommended, ...g.rest]
      .filter((m) => g.keyed || optionId(m) === optionId(chosen))
      .map((m) => ({
        m,
        group: g.note === null ? g.label : `${g.label} · ${g.note}`,
      })),
  );
  const byOption = new Map(models.map(({ m }) => [optionId(m), m]));
  const current = groups
    .flatMap((g) => [...g.recommended, ...g.rest])
    .find((m) => optionId(m) === optionId(chosen));
  const unkeyed = groups.filter((g) => !g.keyed);
  return (
    <View testID="voice-local-model" style={{ gap: space.sm }}>
      <OptionPicker
        testID="voice-local-model-picker"
        selectedId={optionId(chosen)}
        selectedLabel={
          current
            ? labelOf(current)
            : localModelLabel(chosen.provider as LocalModelProvider, chosen.id)
        }
        options={models.map(({ m, group }) => ({ id: optionId(m), label: labelOf(m), group }))}
        disabled={disabled}
        onSelect={(id) => onSelect(byOption.get(id)!)}
        emptyText="No models: add a provider key in Connected services"
        searchPlaceholder="Search models"
      />
      {unkeyed.map((g) => (
        <Pressable
          key={g.provider}
          testID={`voice-local-model-${g.provider}-addkey`}
          accessibilityRole="link"
          onPress={() =>
            router.push({ pathname: '/settings/[page]', params: { page: g.setup.page } })
          }
        >
          <Text style={{ ...typography.meta, color: colors.ink3, textDecorationLine: 'underline' }}>
            {g.setup.text}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
