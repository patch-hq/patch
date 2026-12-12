import { useRef, useState, type JSX } from 'react';
import { LayoutTemplate, Pause, Target } from 'lucide-react';
import {
  LIVE_KINDS,
  goalStateWord,
  isLiveKind,
  liveKindCount,
  overflowCount,
  type ArtifactRef,
  type LiveKind,
  type StatusEntry,
} from '@patch/wire';
import { useChatStatus } from '../../chat/useChatStatus.js';
import { artifactRef } from '../../lib/artifactRef.js';
import { planChips } from '../../lib/chipFit.js';
import { useRowWidths } from '../../lib/useRowWidths.js';
import { findTab } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import type { ChatRow } from '../../stores/types.js';
import { OpenableButton } from '../OpenableLink.js';
import { RunningPopover, type RunningScope } from './RunningPopover.js';
import { ArtifactsPopover } from './ArtifactsPopover.js';
import { ChipPopover } from './ChipPopover.js';
import { GoalControls } from './GoalControls.js';
import { CountChip, ItemChip, MoreChip } from './LiveChip.js';

type PopoverKind = 'goal' | 'running' | 'artifacts';
const POPOVER_LABEL: Record<PopoverKind, string> = {
  goal: 'Goal',
  running: 'Running',
  artifacts: 'Artifacts',
};

function ArtifactChip({
  chatId,
  artifact,
}: {
  chatId: string;
  artifact: ArtifactRef;
}): JSX.Element {
  const ref = artifactRef(artifact.url, chatId);
  const open = useLayoutStore((s) => findTab(s, ref) !== undefined);
  return (
    <OpenableButton
      opens={ref}
      intent="add"
      className={`chat-chip chip-art${open ? ' open' : ''}`}
      data-testid="artifact-chip"
      title={artifact.path}
    >
      <LayoutTemplate size={14} aria-hidden />
      <span className="chip-text">{artifact.title}</span>
    </OpenableButton>
  );
}

type LiveEntry = StatusEntry & { kind: LiveKind };
const isLiveEntry = (e: StatusEntry): e is LiveEntry => isLiveKind(e.kind);

/** The chat's live things, goal and artifacts as one row of chips, each opening its own detail. */
export function ChatChips({
  row,
  onEditGoal,
}: {
  row: ChatRow;
  onEditGoal: () => void;
}): JSX.Element {
  const { entries, artifacts, archiveArtifact } = useChatStatus(row);
  const [open, setOpen] = useState<{
    kind: PopoverKind;
    scope: RunningScope;
    key: string;
    anchor: HTMLElement;
  } | null>(null);
  const toggle =
    (kind: PopoverKind, scope: RunningScope = null) =>
    (e: { currentTarget: HTMLElement }) => {
      const key = `${kind}:${scope?.kind ?? ''}:${scope?.itemId ?? ''}`;
      setOpen(open?.key === key ? null : { kind, scope, key, anchor: e.currentTarget });
    };
  const close = (): void => setOpen(null);
  const byId = new Map(artifacts.map((a) => [a.artifactId, a]));
  const hidden = overflowCount(entries);
  const live = entries.filter(isLiveEntry);
  const rest = entries.filter((e) => !isLiveEntry(e));
  const groups = LIVE_KINDS.map((kind) => ({
    kind,
    entries: live.filter((e) => e.kind === kind),
  })).filter((g) => g.entries.length > 0);

  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const measured = useRowWidths(
    rowRef,
    measureRef,
    `${entries.map((e) => `${e.id}:${e.text}`).join('\n')}`,
  );
  const width = (key: string): number => measured?.widths.get(key) ?? 0;
  const plan = measured
    ? planChips(
        measured.available,
        measured.gap,
        measured.fixed,
        groups.map((g) => ({
          kind: g.kind,
          items: g.entries.map((e) => width(`item:${e.id}`)),
          count: width(`count:${g.kind}`),
        })),
        width('more'),
      )
    : { collapsed: new Set<string>(), shown: groups.length };
  const folded = groups.slice(plan.shown).reduce((n, g) => n + g.entries.length, 0);
  const scopeOf = (e: LiveEntry): RunningScope => ({ kind: e.kind, itemId: e.itemId! });

  const chip = (e: StatusEntry): JSX.Element | null => {
    if (!e.chip) return null;
    if (e.kind === 'artifact') {
      return <ArtifactChip key={e.id} chatId={row.chatId} artifact={byId.get(e.id)!} />;
    }
    if (e.kind === 'goal') {
      const word = goalStateWord(row);
      return (
        <button
          key={e.id}
          type="button"
          className="chat-chip chip-goal"
          data-testid="goal-chip"
          title={e.text}
          aria-expanded={open?.kind === 'goal'}
          onClick={toggle('goal')}
        >
          {word === 'Paused' || word === 'Needs you' ? (
            <Pause size={14} aria-hidden />
          ) : (
            <Target size={14} className="goal-icon-working" aria-hidden />
          )}
          <b>{word}</b>
          <span className="chip-text">{e.text}</span>
          {e.count ? <span className="chip-count">{e.count}</span> : null}
        </button>
      );
    }
    return null;
  };

  const present = (): boolean => {
    if (!open) return false;
    if (open.kind === 'goal') return entries.some((e) => e.kind === 'goal');
    if (open.kind === 'artifacts') return hidden > 0;
    return live.some(
      (e) =>
        !open.scope ||
        (e.kind === open.scope.kind &&
          (open.scope.itemId === undefined || e.itemId === open.scope.itemId)),
    );
  };
  const liveChips = groups
    .slice(0, plan.shown)
    .flatMap((g) =>
      plan.collapsed.has(g.kind)
        ? [
            <CountChip
              key={`count:${g.kind}`}
              kind={g.kind}
              text={liveKindCount(g.kind, g.entries.length)}
              expanded={open?.key === `running:${g.kind}:`}
              onPress={toggle('running', { kind: g.kind })}
            />,
          ]
        : g.entries.map((e) => (
            <ItemChip
              key={e.id}
              kind={g.kind}
              label={e.text}
              expanded={open?.key === `running:${g.kind}:${e.itemId}`}
              onPress={toggle('running', scopeOf(e))}
            />
          )),
    );
  return (
    <>
      <div className="chips" data-testid="chat-chips" ref={rowRef}>
        {liveChips}
        {folded > 0 ? (
          <MoreChip
            hidden={folded}
            expanded={open?.key === 'running::'}
            onPress={toggle('running')}
          />
        ) : null}
        {rest.map(chip)}
      </div>
      <div className="chips-measure" ref={measureRef} aria-hidden>
        {live.map((e) => (
          <ItemChip key={e.id} kind={e.kind} label={e.text} measureKey={`item:${e.id}`} />
        ))}
        {groups.map((g) => (
          <CountChip
            key={g.kind}
            kind={g.kind}
            text={liveKindCount(g.kind, g.entries.length)}
            measureKey={`count:${g.kind}`}
          />
        ))}
        <MoreChip hidden={live.length} measureKey="more" />
      </div>
      {hidden > 0 ? (
        <button
          type="button"
          className="chat-chip chip-more"
          data-testid="artifacts-more"
          aria-expanded={open?.kind === 'artifacts'}
          aria-label={`${hidden} more artifacts`}
          onClick={toggle('artifacts')}
        >
          +{hidden}
        </button>
      ) : null}
      {open && present() ? (
        <ChipPopover
          anchor={open.anchor}
          onClose={close}
          label={POPOVER_LABEL[open.kind]}
          testId={`${open.kind}-popover`}
        >
          {open.kind === 'goal' ? (
            <GoalControls
              row={row}
              set={row.goalSet!}
              onEdit={() => {
                close();
                onEditGoal();
              }}
            />
          ) : open.kind === 'running' ? (
            <RunningPopover key={open.key} chatId={row.chatId} scope={open.scope} />
          ) : (
            <ArtifactsPopover
              chatId={row.chatId}
              artifacts={artifacts}
              onArchive={archiveArtifact}
            />
          )}
        </ChipPopover>
      ) : null}
    </>
  );
}
