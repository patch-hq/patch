// A skill named in the transcript, as a link to its own SKILL.md. Shared by the
// Skill tool-call row and a `/skill` in a sent user message.

import type { JSX } from 'react';
import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import {
  resolveSkillEditTarget,
  type SkillEditTarget,
  skillLabel,
  useChatStore,
} from '@patch/client';
import { Sparkles } from 'lucide-react';
import { openFile } from '../files/openFile.js';

/** The chat whose folder resolves skill names; Markdown rendered outside a chat has none. */
export const SkillRefChatContext = createContext<string | null>(null);

/** `[/name](patch-skill:name)` — the href a user message's skill token is rewritten to. */
export const SKILL_HREF_PREFIX = 'patch-skill:';

export function useSkillTarget(
  chatId: string,
  skillName: string,
): { target: SkillEditTarget; description: string | undefined; open(): void } {
  const chatRow = useChatStore((s) => s.chats[chatId]);
  const folder = chatRow?.folder ?? '';
  const hostId = chatRow?.hostId ?? '';
  const { data } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim() !== '' && hostId.trim() !== '' && skillName !== '',
  });
  const target = resolveSkillEditTarget({ skill: skillName, paths: data?.paths, hostId });
  return {
    target,
    description: skillName ? data?.descriptions[skillName] || undefined : undefined,
    open: () => {
      if (!target || 'reason' in target) return;
      openFile(target.hostId, target.path, { intent: 'add' });
    },
  };
}

/**
 * A skill named in a sent message: a pill with the skill's readable name
 * (spec/14 § Skill chips in sent messages). It opens the skill's file when the
 * file is reachable; otherwise it is drawn but inert, its tooltip the reason.
 */
export function SkillRef({ name }: { name: string }): JSX.Element {
  const chatId = useContext(SkillRefChatContext) ?? '';
  const { target, description, open } = useSkillTarget(chatId, name);
  const body = (
    <>
      <Sparkles size={15} aria-hidden="true" />
      {skillLabel(name)}
    </>
  );
  if (target && !('reason' in target)) {
    return (
      <button
        type="button"
        className="msg-skill-chip"
        data-testid="msg-skill-link"
        title={description}
        aria-label={`Open skill ${skillLabel(name)}`}
        onClick={open}
      >
        {body}
      </button>
    );
  }
  return (
    <span
      className="msg-skill-chip"
      data-testid="msg-skill-chip-inert"
      title={target && 'reason' in target ? target.reason : description}
    >
      {body}
    </span>
  );
}
