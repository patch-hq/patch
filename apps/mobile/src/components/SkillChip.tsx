// A skill named in a sent message, drawn as a pill with the skill's readable
// name (spec/15 § Skill chips in sent messages). Tapping it opens the skill's
// SKILL.md in the host file editor; where there is no file to open, the tap
// says why rather than doing nothing.

import React from 'react';
import { Sparkles } from 'lucide-react-native';
import { errorCopy } from '@patch/wire';
import { skillLabel } from '@patch/client';
import { useOpenSkill } from '../lib/useSkillFiles';
import { MessagePill } from './MessagePill';
import { useUiStore } from '../stores/uiStore';

/** The chat whose folder resolves a sent message's skill names. */
export const SkillChipChatContext = React.createContext<string | null>(null);

export function SkillChip({ name }: { name: string }): React.ReactElement {
  const chatId = React.useContext(SkillChipChatContext) ?? '';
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
    <MessagePill
      testID="msg-skill-chip"
      icon={Sparkles}
      label={label}
      hint={`Open skill ${label}`}
      onPress={onPress}
    />
  );
}
