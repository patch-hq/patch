// The Local voice agent's Thinking model on the phone (spec/14 § Voice, same as
// web): one group per provider. A provider with a key shows its recommended
// models, the chosen one marked, and the rest of its list behind Show all N; one
// without a key is a single row that opens Settings → Connected services.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { type LocalModelChoice, type LocalModelGroup } from '@patch/wire/audio';
import { space, typography, useTheme } from '../../lib/theme';
import { Chips } from './ui';

function GroupModels({
  group,
  chosen,
  disabled,
  onSelect,
}: {
  group: LocalModelGroup;
  chosen: { provider: string; id: string };
  disabled: boolean;
  onSelect: (m: LocalModelChoice) => void;
}): React.ReactElement {
  const colors = useTheme();
  const [all, setAll] = React.useState(false);
  const shown = all ? [...group.recommended, ...group.rest] : group.recommended;
  const byId = new Map(shown.map((m) => [m.id, m]));
  return (
    <>
      {shown.length > 0 ? (
        <Chips
          options={shown.map((m) => m.id)}
          selected={chosen.provider === group.provider ? chosen.id : undefined}
          labelOf={(id) => {
            const m = byId.get(id)!;
            return m.unavailable === undefined ? m.label : `${m.label} (unavailable)`;
          }}
          testIDPrefix={`voice-local-model-${group.provider}`}
          labelPrefix={`${group.label} model`}
          disabled={disabled}
          onSelect={(id) => onSelect(byId.get(id)!)}
        />
      ) : null}
      {group.rest.length > 0 ? (
        <Pressable
          testID={`voice-local-model-${group.provider}-all`}
          accessibilityRole="button"
          onPress={() => setAll(!all)}
        >
          <Text style={{ ...typography.meta, color: colors.ink3, textDecorationLine: 'underline' }}>
            {all ? 'Show fewer' : `Show all ${group.recommended.length + group.rest.length}`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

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
  return (
    <View testID="voice-local-model" style={{ gap: space.md }}>
      {groups.map((g) => (
        <View key={g.provider} testID={`voice-local-model-group-${g.provider}`} style={{ gap: 6 }}>
          <Text style={{ ...typography.meta, color: colors.ink3 }}>{g.label}</Text>
          {g.note === null ? null : (
            <Text
              testID={`voice-local-model-${g.provider}-note`}
              style={{ ...typography.meta, color: colors.ink3 }}
            >
              {g.note}
            </Text>
          )}
          <GroupModels group={g} chosen={chosen} disabled={disabled} onSelect={onSelect} />
          {g.keyed ? null : (
            <Pressable
              testID={`voice-local-model-${g.provider}-addkey`}
              accessibilityRole="link"
              onPress={() =>
                router.push({ pathname: '/settings/[page]', params: { page: g.setup.page } })
              }
            >
              <Text
                style={{ ...typography.meta, color: colors.ink3, textDecorationLine: 'underline' }}
              >
                {g.setup.text}
              </Text>
            </Pressable>
          )}
        </View>
      ))}
    </View>
  );
}
