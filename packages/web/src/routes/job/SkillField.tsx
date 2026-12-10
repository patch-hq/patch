import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { resolveSkillLink } from './pickers.js';

interface SkillFieldProps {
  value: string;
  onChange: (skill: string) => void;
  testid: string;
  /** Where `.claude/skills` is read from, and the host that folder is on. */
  folder: string;
  hostId: string;
  /** What the dropdown says while there is no folder to read skills from. */
  needs: string;
}

/** The skills of the action's target folder, with an Edit link to the file the chosen one lives in. */
export function SkillField({
  value,
  onChange,
  testid,
  folder,
  hostId,
  needs,
}: SkillFieldProps): JSX.Element {
  const chatList = Object.values(useChatStore((s) => s.chats));
  const setActiveChat = useChatStore((s) => s.setActiveChat);
  const openFileInBrowser = useUiStore((s) => s.openFileInBrowser);
  const { data: skillsData } = useQuery({
    queryKey: ['skills', folder, hostId],
    queryFn: () => api.skills(folder, hostId),
    enabled: folder.trim().length > 0 && hostId.trim().length > 0,
  });
  const availableSkills = skillsData?.skills ?? [];
  const opts =
    value && !availableSkills.includes(value) ? [value, ...availableSkills] : availableSkills;
  const placeholder =
    folder.trim() === ''
      ? needs
      : availableSkills.length === 0
        ? '— no skills in this folder —'
        : '— none —';
  const target = resolveSkillLink({
    skill: value,
    paths: skillsData?.paths,
    hostId,
    folder,
    chats: chatList,
  });
  const editLink =
    target === null ? null : 'reason' in target ? (
      <span className="skill-edit-reason" data-testid={`${testid}-edit-unavailable`}>
        {target.reason}
      </span>
    ) : (
      <button
        type="button"
        className="link-btn skill-edit"
        data-testid={`${testid}-edit`}
        onClick={() => {
          setActiveChat(target.chatId);
          openFileInBrowser(target, { placement: 'tab' });
        }}
      >
        Edit
      </button>
    );
  return (
    <label>
      Skill
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testid}>
        <option value="">{placeholder}</option>
        {opts.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      {editLink}
    </label>
  );
}
