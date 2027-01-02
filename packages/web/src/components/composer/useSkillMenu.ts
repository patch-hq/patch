import { useMemo, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  activeToken,
  providerBuiltinCommands,
  providerDescriptor,
  providerForModel,
} from '@patch/wire';
import { api } from '../../api/rest.js';
import { CLEAR_COMMAND_DESCRIPTION, CLEAR_COMMAND_NAME } from '@patch/client';
import { GOAL_COMMAND_DESCRIPTION, GOAL_COMMAND_NAME } from '@patch/wire';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { JOB_COMMAND_DESCRIPTION, JOB_COMMAND_NAME } from '../../lib/jobCommand.js';
import {
  findChipTokens,
  getLastUsedSkill,
  orderSkillsByLastUsed,
  rankByQuery,
  setLastUsedSkill,
  spliceCompletion,
} from '@patch/client';
import { type MenuKeys, useMenuState } from './useMenuState.js';

export const BUILTIN_COMMANDS: { name: string; description: string }[] = [
  { name: CLEAR_COMMAND_NAME, description: CLEAR_COMMAND_DESCRIPTION },
  { name: GOAL_COMMAND_NAME, description: GOAL_COMMAND_DESCRIPTION },
  { name: JOB_COMMAND_NAME, description: JOB_COMMAND_DESCRIPTION },
];

export interface SkillMenuItem {
  name: string;
  isBuiltin: boolean;
  description?: string;
  blocked?: boolean;
}

export interface SkillMenuState extends MenuKeys {
  items: SkillMenuItem[];
  error: string | null;
  noSkills: boolean;
  complete(name: string, isBuiltin: boolean): void;
}

interface Options {
  body: string;
  cursorPos: number;
  folder: string;
  hostId: string | null;
  model: string | null | undefined;
  formRef: RefObject<HTMLElement | null>;
  /** Writes the spliced text back into the draft and parks the caret. */
  applyBody(text: string, cursor: number): void;
}

/** The `/` menu and the skill data completed chips are drawn from. The list is fetched whenever the draft holds a `/`. */
export function useSkillMenu({
  body,
  cursorPos,
  folder,
  hostId,
  model,
  formRef,
  applyBody,
}: Options) {
  const trimmedFolder = folder.trim();
  const token = activeToken(body, cursorPos, '/');
  const { open, keys, dismiss, reopen } = useMenuState(token?.query ?? null);

  const { data, error } = useQuery({
    queryKey: ['skills', trimmedFolder, hostId],
    queryFn: () => api.skills(trimmedFolder, hostId as string),
    enabled: trimmedFolder !== '' && !!hostId && body.includes('/'),
  });
  const skills = data?.skills ?? [];
  const descriptions = data?.descriptions ?? {};

  // The provider's own commands win over a same-named skill (the CLI handles them first).
  const providerCommands = useMemo(() => providerBuiltinCommands(model), [model]);
  const providerLabel = providerDescriptor(providerForModel(model)).label;
  const knownChipNames = useMemo(
    () => new Set<string>([...skills, ...providerCommands, ...BUILTIN_COMMANDS.map((c) => c.name)]),
    [data, providerCommands],
  );
  const chipTokens = useMemo(() => findChipTokens(body, knownChipNames), [body, knownChipNames]);

  let menu: SkillMenuState | null = null;
  if (token !== null && open) {
    const builtins = rankByQuery(BUILTIN_COMMANDS, token.query, (c) => c.name);
    const lastUsed = getLastUsedSkill(trimmedFolder);
    const ranked = orderSkillsByLastUsed(
      rankByQuery(skills, token.query, (s) => s),
      lastUsed,
    );
    // The last-used skill outranks the built-ins so `/` + Enter re-runs it.
    const lead = ranked[0] === lastUsed ? ranked[0] : null;
    const skillItem = (s: string): SkillMenuItem => ({
      name: s,
      isBuiltin: false,
      description: descriptions[s],
      blocked: providerCommands.has(s),
    });
    const items: SkillMenuItem[] = [
      ...(lead === null ? [] : [skillItem(lead)]),
      ...builtins.map((c) => ({ name: c.name, isBuiltin: true, description: c.description })),
      ...ranked.filter((s) => s !== lead).map(skillItem),
    ];
    // Stays closed until the list resolves so `/` never flashes "no skills" while it is in flight.
    if (data !== undefined || error !== null || builtins.length > 0) {
      const complete = (name: string, isBuiltin: boolean): void => {
        if (!isBuiltin && providerCommands.has(name)) return;
        const { text, cursor } = spliceCompletion(body, token.start, cursorPos, `/${name}`);
        applyBody(text, cursor);
        if (!isBuiltin) setLastUsedSkill(trimmedFolder, name);
        dismiss();
      };
      menu = {
        ...keys(items, (item) => complete(item.name, item.isBuiltin)),
        items,
        error: error ? (error as Error).message : null,
        noSkills: skills.length === 0,
        complete,
      };
    }
  }
  useDismissOnClickOff(menu !== null, [formRef], dismiss);

  return {
    menu,
    reopen,
    chipTokens,
    knownChipNames,
    providerCommands,
    providerLabel,
    skillData: {
      descriptions,
      paths: data?.paths ?? {},
      frontmatter: data?.frontmatter ?? {},
    },
  };
}
