import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { radii, space, typography, useTheme } from '../../lib/theme';
import type { SlashMenu as Slash } from './useSlashMenu';

/** The `/` skill list and the `#` job list; tapping a row completes or runs it. */
export function SlashMenu({ menu }: { menu: Slash }): React.ReactElement {
  const colors = useTheme();
  const box = {
    marginBottom: space.xs,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.md,
    backgroundColor: colors.paper,
    overflow: 'hidden' as const,
    maxHeight: 200,
  };
  const row =
    (blocked: boolean) =>
    ({ pressed }: { pressed: boolean }) => ({
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: space.xs,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      backgroundColor: pressed && !blocked ? colors.divider : 'transparent',
    });
  return (
    <>
      {menu.showSkills ? (
        <View testID="skill-menu" style={box}>
          <ScrollView keyboardShouldPersistTaps="handled">
            {menu.skills.map((s) => {
              const blocked = menu.isBlocked(s);
              return (
                <Pressable
                  key={s}
                  testID={`skill-option-${s}`}
                  accessibilityState={{ disabled: blocked }}
                  onPress={() => menu.complete(s)}
                  style={row(blocked)}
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
      {menu.showJobs ? (
        <View testID="job-menu" style={box}>
          <ScrollView keyboardShouldPersistTaps="handled">
            {menu.jobs.map((j) => (
              <Pressable
                key={j.id}
                testID={`job-option-${j.id}`}
                onPress={() => menu.runJob(j)}
                style={row(false)}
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
