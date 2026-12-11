import React from 'react';
import { errorCopy, providerBuiltinCommands } from '@patch/wire';
import { api } from '../../api/rest';
import { activeBangToken, filterJobs, removeBangToken } from '../../lib/jobToken';
import { getLastUsedSkill, orderSkillsByLastUsed, setLastUsedSkill } from '../../lib/lastUsedSkill';
import {
  activeSlashToken,
  chipEndingAt,
  filterSkills,
  findChipTokens,
  spliceCompletion,
} from '../../lib/skillAutocomplete';
import { SLASH_COMMANDS } from '../../lib/slashCommands';
import { useUiStore } from '../../stores/uiStore';
import type { ComposerDraft } from './useComposerDraft';

const BUILTIN_COMMAND_NAMES: string[] = SLASH_COMMANDS.map((c) => c.name);

type Job = { id: string; name: string };

function pushLoadError(title: Parameters<typeof errorCopy.title>[0], e: unknown): void {
  useUiStore.getState().pushError(errorCopy.title(title), { detail: (e as Error).message });
}

/**
 * The `/` skill list, the `#` job list and the chips a completed `/<skill>`
 * becomes. Skills are re-read on every open: the list lives on the host's
 * filesystem. A failed read is shown, never an empty list.
 */
export function useSlashMenu({
  d,
  folder,
  hostId,
  model,
  focusInput,
}: {
  d: ComposerDraft;
  folder: string | undefined;
  hostId: string | null;
  model: string | null | undefined;
  focusInput(): void;
}) {
  const { body, cursorPos } = d;
  const trimmedFolder = (folder ?? '').trim();

  const [skills, setSkills] = React.useState<string[]>([]);
  const [descriptions, setDescriptions] = React.useState<Record<string, string>>({});
  const [frontmatter, setFrontmatter] = React.useState<Record<string, Record<string, string>>>({});
  const [paths, setPaths] = React.useState<Record<string, string>>({});

  const activeToken = activeSlashToken(body, cursorPos);
  const slashQuery = activeToken?.query ?? null;
  const slashActive = activeToken !== null;

  function loadSkills(live: () => boolean, onLoaded?: () => void): Promise<void> {
    return api.skills(trimmedFolder, hostId!).then((r) => {
      if (!live()) return;
      onLoaded?.();
      setSkills(r.skills ?? []);
      setDescriptions(r.descriptions ?? {});
      setFrontmatter(r.frontmatter ?? {});
      setPaths(r.paths ?? {});
    });
  }

  React.useEffect(() => {
    if (!slashActive || trimmedFolder === '' || !hostId) return;
    let live = true;
    loadSkills(() => live).catch((e) => live && pushLoadError('loadSkillsFailed', e));
    return () => {
      live = false;
    };
  }, [slashActive, trimmedFolder, hostId]);

  // A completed `/<skill>` must render as a chip even before `/` has been
  // opened this session (a reopened chat whose draft holds one): primed once
  // per folder, and marked primed only on success so a superseded attempt
  // cannot block a real one.
  const primedFolder = React.useRef<string | null>(null);
  const hasSlash = d.draft.includes('/');
  React.useEffect(() => {
    if (trimmedFolder === '' || slashActive || !hostId || !hasSlash) return;
    if (primedFolder.current === trimmedFolder) return;
    let live = true;
    loadSkills(
      () => live,
      () => {
        primedFolder.current = trimmedFolder;
      },
    ).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [trimmedFolder, hasSlash, slashActive, hostId]);

  // The provider's own commands win over a same-named skill: such a skill
  // shows red and cannot be completed.
  const providerCommands = React.useMemo(
    () =>
      new Set(
        [...providerBuiltinCommands(model)].filter((n) => !BUILTIN_COMMAND_NAMES.includes(n)),
      ),
    [model],
  );
  // Patch's own commands run instead of sending, so they are listed but never chipped.
  const knownChipNames = React.useMemo(
    () => new Set([...skills, ...providerCommands]),
    [skills, providerCommands],
  );
  const chipTokens = React.useMemo(
    () => findChipTokens(body, knownChipNames),
    [body, knownChipNames],
  );

  const filteredSkills =
    slashQuery !== null
      ? [
          ...orderSkillsByLastUsed(
            filterSkills(skills, slashQuery),
            getLastUsedSkill(trimmedFolder),
          ),
          ...filterSkills(
            BUILTIN_COMMAND_NAMES.filter((n) => !skills.includes(n)),
            slashQuery,
          ),
        ]
      : [];

  const bangToken = activeBangToken(body, cursorPos);
  const bangActive = bangToken !== null;
  const [jobList, setJobList] = React.useState<Job[] | null>(null);
  React.useEffect(() => {
    if (!bangActive) return;
    let live = true;
    api
      .listJobs()
      .then((r) => {
        if (live) setJobList((r.jobs as Job[]).map((j) => ({ id: j.id, name: j.name })));
      })
      .catch((e) => live && pushLoadError('loadJobsFailed', e));
    return () => {
      live = false;
    };
  }, [bangActive]);
  const jobs = bangToken !== null && jobList !== null ? filterJobs(jobList, bangToken.query) : [];

  const [previewSkill, setPreviewSkill] = React.useState<{
    name: string;
    description: string | undefined;
  } | null>(null);

  return {
    skills: filteredSkills,
    showSkills: slashActive && filteredSkills.length > 0,
    isBlocked: (name: string): boolean => skills.includes(name) && providerCommands.has(name),
    providerCommands,
    chipTokens,
    jobs,
    showJobs: bangActive && jobs.length > 0,
    previewSkill: previewSkill && { ...previewSkill, frontmatter, paths },
    previewChip: (name: string): void => setPreviewSkill({ name, description: descriptions[name] }),
    closePreview: (): void => setPreviewSkill(null),
    complete(name: string): void {
      if (skills.includes(name) && providerCommands.has(name)) return;
      if (activeToken === null) return;
      const { text, cursor } = spliceCompletion(body, activeToken.start, cursorPos, name);
      d.setBody(text);
      d.placeCaret(cursor);
      setLastUsedSkill(trimmedFolder, name);
    },
    /** The + menu's Skill entry: a `/` at the caret, after a space if it would glue onto a word. */
    start(): void {
      const at = Math.min(cursorPos, body.length);
      const glue = at > 0 && !/\s/.test(body.charAt(at - 1)) ? ' ' : '';
      d.setBody(`${body.slice(0, at)}${glue}/${body.slice(at)}`);
      d.placeCaret(at + glue.length + 1);
      focusInput();
    },
    /** Tapping a job runs it now and removes the token; no turn is sent. */
    runJob(job: Job): void {
      if (bangToken === null) return;
      const { text, cursor } = removeBangToken(body, bangToken, cursorPos);
      d.setBody(text);
      d.placeCaret(cursor);
      api.runJob(job.id).catch((e) => pushLoadError('jobNotRun', e));
    },
    /** Backspace right after a chip removes the whole `/<skill> `. Returns whether it did. */
    backspace(): boolean {
      if (d.selectionEndRef.current !== cursorPos) return false;
      const chip = chipEndingAt(body, cursorPos, knownChipNames);
      if (!chip) return false;
      d.setBody(body.slice(0, chip.start) + body.slice(cursorPos));
      d.placeCaret(chip.start);
      return true;
    },
  };
}

export type SlashMenu = ReturnType<typeof useSlashMenu>;
