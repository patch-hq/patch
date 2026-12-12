import type { JSX } from 'react';
import { Bot, CalendarClock, Eye, Globe, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { LiveKind } from '@patch/wire';
import { MEASURE_KEY, PLANNED } from '../../lib/useRowWidths.js';

export const LIVE_ICON: Record<LiveKind, LucideIcon> = {
  agent: Bot,
  watch: Eye,
  process: SquareTerminal,
  browser: Globe,
  tick: CalendarClock,
};

interface RunChipProps {
  kind: LiveKind;
  text: string;
  testId: string;
  /** Set on the unseen copy the row measures: same look, nothing to press or find. */
  measureKey?: string;
  expanded?: boolean;
  onPress?: (e: { currentTarget: HTMLElement }) => void;
}

/** A live chip: the kind's icon, which pulses while it runs, and what to say. */
function RunChip({ kind, text, testId, measureKey, expanded, onPress }: RunChipProps): JSX.Element {
  const Icon = LIVE_ICON[kind];
  const body = (
    <>
      <Icon className="chip-live-icon" size={14} aria-hidden />
      <span className="chip-text">{text}</span>
    </>
  );
  if (measureKey !== undefined) {
    return (
      <span className="chat-chip chip-run" {...{ [MEASURE_KEY]: measureKey }}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="chat-chip chip-run"
      data-testid={testId}
      data-kind={kind}
      {...{ [PLANNED]: '' }}
      title={text}
      aria-expanded={expanded}
      onClick={onPress}
    >
      {body}
    </button>
  );
}

type Shared = Pick<RunChipProps, 'measureKey' | 'expanded' | 'onPress'>;

/** One live thing, named by its own label. */
export const ItemChip = ({
  label,
  ...p
}: Shared & { kind: LiveKind; label: string }): JSX.Element => (
  <RunChip text={label} testId="running-chip" {...p} />
);

/** Every live thing of one kind, counted: "3 agents". */
export const CountChip = (p: Shared & { kind: LiveKind; text: string }): JSX.Element => (
  <RunChip testId="running-count-chip" {...p} />
);

/** The live things that did not fit, as "+N". */
export function MoreChip({
  hidden,
  measureKey,
  expanded,
  onPress,
}: Shared & { hidden: number }): JSX.Element {
  const text = `+${hidden}`;
  if (measureKey !== undefined) {
    return (
      <span className="chat-chip chip-more" {...{ [MEASURE_KEY]: measureKey }}>
        {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="chat-chip chip-more"
      data-testid="running-more"
      {...{ [PLANNED]: '' }}
      aria-expanded={expanded}
      aria-label={`${hidden} more running`}
      onClick={onPress}
    >
      {text}
    </button>
  );
}
