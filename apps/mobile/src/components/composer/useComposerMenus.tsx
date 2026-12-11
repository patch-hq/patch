// The composer's `/` skill list, completed-skill chips and `#` job list
// (spec/15 § Composer, § Skill autocomplete).

import React from 'react';
import { Text } from 'react-native';
import { providerBuiltinCommands, errorCopy } from '@patch/wire';
import { api } from '../../api/rest';
import { useUiStore } from '../../stores/uiStore';
import { joinQuotes } from '../../lib/composerQuotes';
import { activeBangToken, filterJobs, removeBangToken } from '../../lib/jobToken';
import {
  filterSkills,
  activeSlashToken,
  findChipTokens,
  spliceCompletion,
  type ChipToken,
} from '../../lib/skillAutocomplete';
import { getLastUsedSkill, setLastUsedSkill, orderSkillsByLastUsed } from '../../lib/lastUsedSkill';
import { SLASH_COMMANDS } from '../../lib/slashCommands';
import { useTheme } from '../../lib/theme';
import type { ChatRow } from '../../stores/types';
import type { NewChatSetup } from '../Composer';
import type { TextInputInstance } from 'react-native';

const BUILTIN_COMMAND_NAMES: string[] = SLASH_COMMANDS.map((c) => c.name);

export interface MenusParams {
  body: string;
  draft: string;
  quotes: string[];
  cursorPos: number;
  folder?: string;
  row: ChatRow | undefined;
  setup?: NewChatSetup;
  updateDraft(next: string): void;
  pendingCursorRef: React.MutableRefObject<number | null>;
  inputRef: React.RefObject<TextInputInstance | null>;
}

export function useComposerMenus({
  body,
  draft,
  quotes,
  cursorPos,
  folder,
  row,
  setup,
  updateDraft,
  pendingCursorRef,
  inputRef,
}: MenusParams) {
  const colors = useTheme();
  const [skills, setSkills] = React.useState<string[]>([]);
  const [skillDescriptions, setSkillDescriptions] = React.useState<Record<string, string>>({});
  const [skillFrontmatter, setSkillFrontmatter] = React.useState<
    Record<string, Record<string, string>>
  >({});
  const [skillPaths, setSkillPaths] = React.useState<Record<string, string>>({});
  const activeToken = activeSlashToken(body, cursorPos);
  const slashQuery = activeToken?.query ?? null;
  const slashActive = activeToken !== null;
  const trimmedFolder = (folder ?? '').trim();
  // A new chat has no row yet — its host is the setup's pick (same rule as
  // `usageHostId`); reading `row?.hostId` alone left the `/` list never loading.
  const skillsHostId = setup ? setup.hostId : (row?.hostId ?? null);
  React.useEffect(() => {
    // Re-read on EVERY open, not once per folder: the list lives on the host's
    // filesystem and changes there must show up on the next `/`. Typing more of
    // the query does not refetch (`slashQuery` is not a dependency), and the
    // last loaded list stays on screen while the new one is in flight. NO
    // FALLBACK: a failed fetch surfaces an error rather than a silently empty
    // list.
    if (!slashActive || trimmedFolder === '' || !skillsHostId) return;
    let live = true;
    void api
      .skills(trimmedFolder, skillsHostId)
      .then((r) => {
        if (!live) return;
        setSkills(r.skills ?? []);
        setSkillDescriptions(r.descriptions ?? {});
        setSkillFrontmatter(r.frontmatter ?? {});
        setSkillPaths(r.paths ?? {});
      })
      .catch((e) => {
        if (live)
          useUiStore
            .getState()
            .pushError(errorCopy.title('loadSkillsFailed'), { detail: (e as Error).message });
      });
    return () => {
      live = false;
    };
  }, [slashActive, trimmedFolder, skillsHostId]);
  // spec/15 § Skill autocomplete — chips: a completed `/<skill>` must be
  // recognised (and rendered as a chip, with its preview reachable) even
  // before `/` has ever been opened this session — e.g. reopening a chat
  // whose draft already holds one. Primed in the background the first time
  // the draft contains a `/` at all, once per folder; skipped whenever
  // `slashActive` (the interactive fetch above already covers that open —
  // firing both on the very first `/` typed would double-fetch). Marked
  // "primed" only on SUCCESS: an attempt that gets superseded before it
  // resolves must not block a later, real one from ever trying (see
  // packages/web/src/components/Composer.tsx's identical guard for why).
  const chipFetchPrimedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (trimmedFolder === '' || slashActive || !skillsHostId) return;
    if (chipFetchPrimedRef.current === trimmedFolder) return;
    if (!draft.includes('/')) return;
    let live = true;
    void api
      .skills(trimmedFolder, skillsHostId)
      .then((r) => {
        if (!live) return;
        chipFetchPrimedRef.current = trimmedFolder;
        setSkills(r.skills ?? []);
        setSkillDescriptions(r.descriptions ?? {});
        setSkillFrontmatter(r.frontmatter ?? {});
        setSkillPaths(r.paths ?? {});
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [trimmedFolder, draft, slashActive, skillsHostId]);
  // The skill last completed in this folder sorts to the top (spec/15 § Skill
  // autocomplete) — ordering only, applied AFTER the typed prefix filter.
  const filteredSkills =
    slashQuery !== null
      ? [
          ...orderSkillsByLastUsed(
            filterSkills(skills, slashQuery),
            getLastUsedSkill(trimmedFolder),
          ),
          // Built-in commands (lib/slashCommands.ts) follow the folder's skills, as on web.
          ...filterSkills(
            BUILTIN_COMMAND_NAMES.filter((n) => !skills.includes(n)),
            slashQuery,
          ),
        ]
      : [];
  const showSkillMenu = slashActive && filteredSkills.length > 0;
  // The provider's own commands win over a same-named skill (the CLI handles
  // them first), so such a skill is shown red and cannot be completed; typed,
  // the token reads amber as a command. Patch's own commands are exempt.
  const providerCommands = React.useMemo(
    () =>
      new Set(
        [...providerBuiltinCommands(row?.model)].filter((n) => !BUILTIN_COMMAND_NAMES.includes(n)),
      ),
    [row?.model],
  );
  // Every name a chip can legitimately be: the folder's skills. The built-in
  // commands (lib/slashCommands.ts) are offered in the list but are not
  // chipped — they run instead of sending, so there is no skill to preview.
  const knownChipNames = React.useMemo(
    () => new Set([...skills, ...providerCommands]),
    [skills, providerCommands],
  );
  const chipTokens = React.useMemo(
    () => findChipTokens(body, knownChipNames),
    [body, knownChipNames],
  );
  const [previewSkill, setPreviewSkill] = React.useState<{
    name: string;
    description: string | undefined;
  } | null>(null);
  /** The draft text with every completed `/<skill>` swapped for a boxed,
   *  tappable chip (spec/15 § Skill autocomplete — tapping shows the same
   *  preview the `/` list would). */
  function renderChipMirror(): React.ReactNode[] {
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    chipTokens.forEach((chip: ChipToken, i: number) => {
      if (chip.start > cursor) {
        nodes.push(<Text key={`t${i}`}>{body.slice(cursor, chip.start)}</Text>);
      }
      nodes.push(
        <Text
          key={`c${i}`}
          testID="composer-chip"
          onPress={() =>
            setPreviewSkill({ name: chip.name, description: skillDescriptions[chip.name] })
          }
          style={{
            backgroundColor: colors.divider,
            color: providerCommands.has(chip.name) ? colors.amber : colors.leaf,
            borderRadius: 4,
          }}
        >
          {`/${chip.name}`}
        </Text>,
      );
      cursor = chip.end;
    });
    if (cursor < body.length) nodes.push(<Text key="tail">{body.slice(cursor)}</Text>);
    return nodes;
  }
  // Run a job (spec/15 § Composer): `#` opens a list of jobs where `/` opens
  // skills. Tapping one fires it now (POST /api/jobs/:id/run, the Jobs tab's
  // run) and removes the token; no chat turn is sent. Re-read on every open.
  // NO FALLBACK: a failed read or run is surfaced.
  const bangToken = activeBangToken(body, cursorPos);
  const bangActive = bangToken !== null;
  const [jobList, setJobList] = React.useState<{ id: string; name: string }[] | null>(null);
  React.useEffect(() => {
    if (!bangActive) return;
    let live = true;
    void api
      .listJobs()
      .then((r) => {
        if (live)
          setJobList(
            (r.jobs as { id: string; name: string }[]).map((j) => ({ id: j.id, name: j.name })),
          );
      })
      .catch((e) => {
        if (live)
          useUiStore
            .getState()
            .pushError(errorCopy.title('loadJobsFailed'), { detail: (e as Error).message });
      });
    return () => {
      live = false;
    };
  }, [bangActive]);
  const bangItems =
    bangToken !== null && jobList !== null ? filterJobs(jobList, bangToken.query) : [];
  const showJobMenu = bangActive && bangItems.length > 0;
  const runJobItem = (job: { id: string; name: string }): void => {
    if (bangToken === null) return;
    const { text, cursor } = removeBangToken(body, bangToken, cursorPos);
    updateDraft(joinQuotes(quotes, text));
    pendingCursorRef.current = cursor;
    void api.runJob(job.id).catch((err) => {
      useUiStore
        .getState()
        .pushError(errorCopy.title('jobNotRun'), { detail: (err as Error).message });
    });
  };
  const completeSkill = (name: string): void => {
    if (skills.includes(name) && providerCommands.has(name)) return;
    if (activeToken === null) return;
    const { text, cursor } = spliceCompletion(body, activeToken.start, cursorPos, name);
    updateDraft(joinQuotes(quotes, text));
    pendingCursorRef.current = cursor;
    // Remembered per folder so the next `/` defaults to it.
    setLastUsedSkill(trimmedFolder, name);
  };
  // The + menu's Skill entry: puts a `/` at the caret (after a space if it
  // would glue onto a word) and the autocomplete takes over.
  const startSkill = (): void => {
    const at = Math.min(cursorPos, body.length);
    const glue = at > 0 && !/\s/.test(body.charAt(at - 1)) ? ' ' : '';
    updateDraft(joinQuotes(quotes, `${body.slice(0, at)}${glue}/${body.slice(at)}`));
    pendingCursorRef.current = at + glue.length + 1;
    inputRef.current?.focus();
  };

  return {
    chipTokens,
    renderChipMirror,
    showSkillMenu,
    filteredSkills,
    skills,
    providerCommands,
    completeSkill,
    startSkill,
    showJobMenu,
    bangItems,
    runJobItem,
    previewSkill,
    setPreviewSkill,
    skillFrontmatter,
    skillPaths,
    knownChipNames,
  };
}
