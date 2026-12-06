import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { providerBuiltinCommands, providerDescriptor, providerForModel } from '@patch/wire';
import { api } from '../../api/rest.js';
import { CLEAR_COMMAND_DESCRIPTION, CLEAR_COMMAND_NAME } from '../../lib/clearCommand.js';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { GOAL_COMMAND_DESCRIPTION, GOAL_COMMAND_NAME } from '../../lib/goalCommand.js';
import { JOB_COMMAND_DESCRIPTION, JOB_COMMAND_NAME } from '../../lib/jobCommand.js';
import {
  getLastUsedSkill,
  orderSkillsByLastUsed,
  setLastUsedSkill,
} from '../../lib/lastUsedSkill.js';
import { rankByQuery } from '../../lib/skillMatch.js';
import { activeSlashToken, findChipTokens, spliceCompletion } from '../../lib/skillToken.js';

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

export interface SkillMenuState {
  items: SkillMenuItem[];
  size: number;
  activeIndex: number;
  error: string | null;
  noSkills: boolean;
  setIndex(i: number): void;
  move(delta: number): void;
  /** Completes the highlighted row. */
  pick(): void;
  complete(name: string, isBuiltin: boolean): void;
  dismiss(): void;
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
  const token = activeSlashToken(body, cursorPos);
  const query = token?.query ?? null;
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [query]);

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
  if (token !== null && !dismissed) {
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
      const activeIndex = Math.min(index, Math.max(0, items.length - 1));
      const active = items[activeIndex];
      const complete = (name: string, isBuiltin: boolean): void => {
        if (!isBuiltin && providerCommands.has(name)) return;
        const { text, cursor } = spliceCompletion(body, token.start, cursorPos, name);
        applyBody(text, cursor);
        if (!isBuiltin) setLastUsedSkill(trimmedFolder, name);
        setDismissed(true);
      };
      menu = {
        items,
        size: items.length,
        activeIndex,
        error: error ? (error as Error).message : null,
        noSkills: skills.length === 0,
        setIndex,
        move: (delta) => setIndex((i) => (i + delta + items.length) % items.length),
        dismiss: () => setDismissed(true),
        pick: () => active && complete(active.name, active.isBuiltin),
        complete,
      };
    }
  }
  useDismissOnClickOff(menu !== null, [formRef], () => setDismissed(true));

  return {
    menu,
    reopen: () => setDismissed(false),
    chipTokens,
    knownChipNames,
    providerCommands,
    providerLabel,
    skillData: {
      descriptions,
      paths: data?.paths ?? {},
      frontmatter: data?.frontmatter ?? {},
      hostId: hostId ?? '',
      folder: trimmedFolder,
    },
  };
}
