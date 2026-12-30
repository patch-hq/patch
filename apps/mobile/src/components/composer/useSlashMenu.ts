import React from 'react';
import {
  errorCopy,
  providerBuiltinCommands,
  activeToken,
  filterJobs,
  removeBangToken,
} from '@patch/wire';
import { api } from '../../api/rest';
import {
  chipEndingAt,
  findChipTokens,
  getLastUsedSkill,
  orderSkillsByLastUsed,
  rankByQuery,
  setLastUsedSkill,
  spliceCompletion,
  jobsCopy,
  resolveSkillEditTarget,
} from '@patch/client';
import { useOpenFile, useOpenReference } from '../../lib/workspace';
import { SLASH_COMMANDS } from '../../lib/slashCommands';
import { useSkillFiles } from '../../lib/useSkillFiles';
import { useUiStore } from '../../stores/uiStore';
import type { ComposerDraft } from './useComposerDraft';

const BUILTIN_COMMAND_NAMES: string[] = SLASH_COMMANDS.map((c) => c.name);
const NO_NAMES: ReadonlySet<string> = new Set();

type Job = { id: string; name: string };

function pushLoadError(title: Parameters<typeof errorCopy.title>[0], e: unknown): void {
  useUiStore.getState().pushError(errorCopy.title(title), { detail: e as Error });
}

/**
 * The `/` skill list, the `#` job list and the chips completed
 * `/<skill>`s and files become. The skills come from the shared `useSkillFiles` entry for the
 * folder, read again each time `/` opens: the list lives on the host's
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
  const openFile = useOpenFile();
  const openReference = useOpenReference();
  const pressed = React.useRef(false);

  const slashToken = d.selecting ? null : activeToken(body, cursorPos, '/');
  const slashQuery = slashToken?.query ?? null;
  const slashActive = slashToken !== null;

  // A draft with no `/` has no chip to draw and no menu to offer, so the host is not asked.
  const needsSkills = d.draft.includes('/');
  const { files, error: skillsError } = useSkillFiles(
    needsSkills ? (hostId ?? '') : '',
    trimmedFolder,
    slashActive,
  );
  const skillNames = files?.names ?? NO_NAMES;
  const skills = React.useMemo(() => [...skillNames], [skillNames]);
  React.useEffect(() => {
    if (slashActive && skillsError !== null) pushLoadError('loadSkillsFailed', skillsError);
  }, [slashActive, skillsError]);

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
    () => new Set([...skillNames, ...providerCommands]),
    [skillNames, providerCommands],
  );

  const filteredSkills =
    slashQuery !== null
      ? [
          ...orderSkillsByLastUsed(
            rankByQuery(skills, slashQuery, (n) => n),
            getLastUsedSkill(trimmedFolder),
          ),
          ...rankByQuery(
            BUILTIN_COMMAND_NAMES.filter((n) => !skillNames.has(n)),
            slashQuery,
            (n) => n,
          ),
        ]
      : [];

  const bangToken = activeToken(body, cursorPos, '#');
  const bangActive = bangToken !== null;
  const jobsHeld = jobsCopy().use((c) => c.value);
  React.useEffect(() => {
    if (bangActive) void jobsCopy().refresh();
  }, [bangActive]);
  const jobList = jobsHeld === undefined ? null : (jobsHeld.jobs as Job[]);
  const jobs = bangToken !== null && jobList !== null ? filterJobs(jobList, bangToken.query) : [];

  const chips = React.useMemo(() => findChipTokens(body, knownChipNames), [body, knownChipNames]);

  /** Backspace right after a chip removes it whole. */
  function backspace(): void {
    const { start, end } = d.selectionRef.current;
    if (start !== end) return;
    const chip = chipEndingAt(body, start, knownChipNames);
    if (!chip) return;
    d.setBody(body.slice(0, chip.start) + body.slice(start));
    d.placeCaret(chip.start);
  }

  return {
    skills: filteredSkills,
    showSkills: slashActive && filteredSkills.length > 0,
    isBlocked: (name: string): boolean => skillNames.has(name) && providerCommands.has(name),
    providerCommands,
    chipNames: knownChipNames,
    chips,
    jobs,
    showJobs: bangActive && jobs.length > 0,
    /**
     * A tap on a chip is the input's press followed by the selection that press places (the
     * input sends them in that order). A touch start or a key drops a press whose selection
     * never came, because the caret did not move.
     */
    pressIn: (): void => {
      pressed.current = false;
    },
    press: (): void => {
      pressed.current = true;
    },
    keyPressed(key: string): void {
      pressed.current = false;
      if (key === 'Backspace') backspace();
    },
    /** The caret the input just reported: a press that put it strictly inside a chip opens the skill or file. */
    caretMoved(start: number, end: number): void {
      if (!pressed.current) return;
      pressed.current = false;
      if (start !== end) return;
      const chip = chips.find((c) => c.start < start && start < c.end);
      if (!chip) return;
      // Past the chip's closing space, so the caret is not left in a token that reopens the `/` menu,
      // and the next tap on the chip moves it again.
      d.moveCaret(chip.end + 1);
      if (chip.kind === 'file') {
        if (hostId !== null) openReference(hostId, trimmedFolder, chip.path);
        return;
      }
      const target = resolveSkillEditTarget({
        skill: chip.name,
        paths: files?.paths,
        hostId: hostId ?? '',
      });
      if (target === null) return;
      if ('reason' in target)
        useUiStore
          .getState()
          .pushError(errorCopy.title('openSkillFailed'), { detail: target.reason });
      else openFile(target.hostId, target.path);
    },
    complete(name: string): void {
      if (skillNames.has(name) && providerCommands.has(name)) return;
      if (slashToken === null) return;
      const { text, cursor } = spliceCompletion(body, slashToken.start, cursorPos, `/${name}`);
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
  };
}

export type SlashMenu = ReturnType<typeof useSlashMenu>;
