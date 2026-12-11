// The lists above the input: quoted text cards, `/` skills and `#` jobs
// (spec/15 § Composer).

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { joinQuotes } from '../../lib/composerQuotes';
import { radii, space, typography, useTheme } from '../../lib/theme';
import type { useComposerMenus } from './useComposerMenus';

export function QuoteCards({
  quotes,
  body,
  updateDraft,
}: {
  quotes: string[];
  body: string;
  updateDraft(next: string): void;
}): React.ReactElement | null {
  const colors = useTheme();
  return (
    <>
      {/* Quote cards stacked above the input (spec/15 § Composer — quotes). */}
      {quotes.length > 0 ? (
        <View testID="composer-quotes" style={{ gap: space.xs, paddingBottom: space.xs }}>
          {quotes.map((q, i) => (
            <View
              key={i}
              testID="composer-quote"
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: space.xs,
                paddingVertical: space.xs,
                paddingLeft: space.sm,
                paddingRight: space.xs,
                borderLeftWidth: 3,
                borderLeftColor: colors.ink2,
                borderRadius: radii.sm,
                backgroundColor: colors.paper,
              }}
            >
              <Text style={{ flex: 1, color: colors.ink2 }} numberOfLines={3}>
                {q}
              </Text>
              <Pressable
                testID="composer-quote-remove"
                accessibilityLabel="remove quote"
                hitSlop={8}
                onPress={() =>
                  updateDraft(
                    joinQuotes(
                      quotes.filter((_, j) => j !== i),
                      body,
                    ),
                  )
                }
              >
                <X size={16} color={colors.ink2} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

export function SuggestionMenus({
  menus,
}: {
  menus: ReturnType<typeof useComposerMenus>;
}): React.ReactElement {
  const colors = useTheme();
  const {
    showSkillMenu,
    filteredSkills,
    skills,
    providerCommands,
    completeSkill,
    showJobMenu,
    bangItems,
    runJobItem,
  } = menus;
  return (
    <>
      {/* Skill autocomplete list (spec/15 § Composer). Tap a row to complete. */}
      {showSkillMenu ? (
        <View
          testID="skill-menu"
          style={{
            marginBottom: space.xs,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.md,
            backgroundColor: colors.paper,
            overflow: 'hidden',
            maxHeight: 200,
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled">
            {filteredSkills.map((s) => {
              const blocked = skills.includes(s) && providerCommands.has(s);
              return (
                <Pressable
                  key={s}
                  testID={`skill-option-${s}`}
                  accessibilityState={{ disabled: blocked }}
                  onPress={() => completeSkill(s)}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: space.xs,
                    paddingHorizontal: space.md,
                    paddingVertical: space.sm,
                    backgroundColor: pressed && !blocked ? colors.divider : 'transparent',
                  })}
                >
                  <Text
                    style={{ ...typography.secondary, color: blocked ? colors.red : colors.leaf }}
                  >
                    /
                  </Text>
                  <Text
                    style={{ ...typography.secondary, color: blocked ? colors.red : colors.ink }}
                  >
                    {s}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {/* Run-a-job list (spec/15 § Composer). Tap a row to run that job. */}
      {showJobMenu ? (
        <View
          testID="job-menu"
          style={{
            marginBottom: space.xs,
            borderWidth: 1,
            borderColor: colors.divider,
            borderRadius: radii.md,
            backgroundColor: colors.paper,
            overflow: 'hidden',
            maxHeight: 200,
          }}
        >
          <ScrollView keyboardShouldPersistTaps="handled">
            {bangItems.map((j) => (
              <Pressable
                key={j.id}
                testID={`job-option-${j.id}`}
                onPress={() => runJobItem(j)}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space.xs,
                  paddingHorizontal: space.md,
                  paddingVertical: space.sm,
                  backgroundColor: pressed ? colors.divider : 'transparent',
                })}
              >
                <Text style={{ ...typography.secondary, color: colors.leaf }}>!</Text>
                <Text style={{ ...typography.secondary, color: colors.ink }}>{j.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
    </>
  );
}
