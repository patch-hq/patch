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
import { fonts, radii, skillChipColors, useTheme } from '../lib/theme';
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
  const act = React.useCallback((): boolean => {
    if (open) {
      open();
      return true;
    }
    if (reason !== null) {
      useUiStore.getState().pushError(errorCopy.title('openSkillFailed'), { detail: reason });
      return true;
    }
    return false;
  }, [open, reason]);
  // A tap while the skills list is still loading is kept and carried out when
  // the answer arrives, rather than dropped.
  const waiting = React.useRef(false);
  React.useEffect(() => {
    if (waiting.current && act()) waiting.current = false;
  }, [act]);
  const onPress = (): void => {
    if (!act()) waiting.current = true;
  };
  return (
    <Pressable
      testID="msg-skill-chip"
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={`Open skill ${label}`}
      hitSlop={6}
      // An inline View inside a line of Text sits on the line's bottom edge;
      // nudging it down puts its text on the words' baseline.
      style={{ transform: [{ translateY: 4 }] }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          maxWidth: '100%',
          gap: 5,
          paddingLeft: 8,
          paddingRight: 10,
          // Fully round on one line; a wrapped long name reads as a rounded box.
          borderRadius: radii.lg,
          borderWidth: 1,
          borderColor: chip.border,
          backgroundColor: chip.raised,
        }}
      >
        <Sparkles size={14} color={chip.text} />
        <Text
          style={{
            color: chip.text,
            fontFamily: fonts.bodyMedium,
            fontSize: 16,
            lineHeight: 22,
            flexShrink: 1,
          }}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
