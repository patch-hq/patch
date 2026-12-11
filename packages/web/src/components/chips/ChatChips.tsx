import { useState, type JSX } from 'react';
import { ChevronDown, LayoutTemplate, LoaderCircle, Pause, Target } from 'lucide-react';
import { goalStateWord, overflowCount, type ArtifactRef, type StatusEntry } from '@patch/wire';
import { useChatStatus } from '../../chat/useChatStatus.js';
import { artifactRef } from '../../lib/artifactRef.js';
import { findByRef } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import type { ChatRow } from '../../stores/types.js';
import { OpenableButton } from '../OpenableLink.js';
import { AgentsPopover } from './AgentsPopover.js';
import { ArtifactsPopover } from './ArtifactsPopover.js';
import { ChipPopover } from './ChipPopover.js';
import { GoalControls } from './GoalControls.js';

type PopoverKind = 'goal' | 'agents' | 'artifacts';
const POPOVER_LABEL: Record<PopoverKind, string> = {
  goal: 'Goal',
  agents: 'Running',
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
  const open = useLayoutStore((s) => findByRef(s, ref) !== undefined);
  return (
    <OpenableButton
      opens={ref}
      intent="side"
      className={`chat-chip chip-art${open ? ' open' : ''}`}
      data-testid="artifact-chip"
      title={artifact.path}
    >
      <LayoutTemplate size={14} aria-hidden />
      <span className="chip-text">{artifact.title}</span>
    </OpenableButton>
  );
}

/** The chat's goal, agents and artifacts as one row of chips, each opening its own detail. */
export function ChatChips({
  row,
  onEditGoal,
  onGoalDone,
}: {
  row: ChatRow;
  onEditGoal: () => void;
  onGoalDone: (() => void) | undefined;
}): JSX.Element {
  const { entries, artifacts, archiveArtifact } = useChatStatus(row);
  const [open, setOpen] = useState<{ kind: PopoverKind; anchor: HTMLElement } | null>(null);
  const toggle = (kind: PopoverKind) => (e: { currentTarget: HTMLElement }) =>
    setOpen(open?.kind === kind ? null : { kind, anchor: e.currentTarget });
  const close = (): void => setOpen(null);
  const byId = new Map(artifacts.map((a) => [a.artifactId, a]));
  const hidden = overflowCount(entries);

  const chip = (e: StatusEntry): JSX.Element | null => {
    if (!e.chip) return null;
    if (e.kind === 'artifact') {
      return <ArtifactChip key={e.id} chatId={row.chatId} artifact={byId.get(e.id)!} />;
    }
    if (e.kind === 'agents') {
      return (
        <button
          key={e.id}
          type="button"
          className="chat-chip chip-run"
          data-testid="agents-chip"
          aria-expanded={open?.kind === 'agents'}
          onClick={toggle('agents')}
        >
          <LoaderCircle className="status-spinner" size={14} aria-hidden />
          {e.text}
          <ChevronDown size={13} aria-hidden />
        </button>
      );
    }
    if (e.kind === 'goal') {
      const word = goalStateWord(row);
      return (
        <button
          key={e.id}
          type="button"
          className="chat-chip chip-goal"
          data-testid="goal-chip"
          title={row.goal ?? undefined}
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
        </button>
      );
    }
    return null;
  };

  const present = {
    goal: entries.some((e) => e.kind === 'goal'),
    agents: entries.some((e) => e.kind === 'agents'),
    artifacts: hidden > 0,
  };
  return (
    <>
      <div className="chips" data-testid="chat-chips">
        {entries.map(chip)}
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
      {open && present[open.kind] ? (
        <ChipPopover
          anchor={open.anchor}
          onClose={close}
          label={POPOVER_LABEL[open.kind]}
          testId={`${open.kind}-popover`}
        >
          {open.kind === 'goal' ? (
            <GoalControls
              row={row}
              onEdit={() => {
                close();
                onEditGoal();
              }}
              onDone={
                onGoalDone &&
                (() => {
                  close();
                  onGoalDone();
                })
              }
            />
          ) : open.kind === 'agents' ? (
            <AgentsPopover chatId={row.chatId} />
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
