// A skill named in a sent message, drawn as a pill with the skill's readable
// name (spec/15 § Skill chips in sent messages). Tapping it opens the skill's
// SKILL.md in the host file editor; where there is no file to open, the tap
// says why rather than doing nothing.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Sparkles } from 'lucide-react-native';
import { errorCopy } from '@patch/wire';
import { skillLabel } from '@patch/client';
import { useOpenSkill } from '../lib/useSkillFiles';
import { fonts, skillChipColors, useTheme } from '../lib/theme';
import { useUiStore } from '../stores/uiStore';

/** The chat whose folder resolves a sent message's skill names. */
export const SkillChipChatContext = React.createContext<string | null>(null);

/** `[/name](patch-skill:name)` — the href a sent message's skill token is rewritten to. */
export const SKILL_HREF_PREFIX = 'patch-skill:';

export function SkillChip({ name }: { name: string }): React.ReactElement {
  const chatId = React.useContext(SkillChipChatContext) ?? '';
  const chip = skillChipColors(useTheme());
  const { open, reason } = useOpenSkill(chatId, name);
  const label = skillLabel(name);
  const onPress = (): void => {
    if (open) open();
    else if (reason !== null)
      useUiStore.getState().pushError(errorCopy.title('openSkillFailed'), { detail: reason });
  };
  return (
    <Pressable
      testID="msg-skill-chip"
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={`Open skill ${label}`}
      hitSlop={6}
      // An inline View inside a line of Text sits on the line's bottom edge;
      // the small negative offset puts its text on the words' baseline.
      style={{ transform: [{ translateY: 4 }] }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          paddingLeft: 8,
          paddingRight: 10,
          borderRadius: chip.radius,
          borderWidth: 1,
          borderColor: chip.border,
          backgroundColor: chip.raised,
        }}
      >
        <Sparkles size={14} color={chip.text} />
        <Text
          style={{ color: chip.text, fontFamily: fonts.bodyMedium, fontSize: 16, lineHeight: 22 }}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
