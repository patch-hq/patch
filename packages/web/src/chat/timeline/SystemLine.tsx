import { Fragment, memo, useState, type JSX } from 'react';
import {
  ArrowLeftRight,
  Bot,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  CornerDownLeft,
  Eye,
  Flag,
  Info,
  LayoutPanelTop,
  Link2,
  ListChecks,
  Minimize2,
  Phone,
  Shield,
  SquareTerminal,
  StickyNote,
  Target,
  Unplug,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { goalLineIsEvent, type SystemLine as Line } from '@patch/wire';
import { describeLine, type LineBody, type LineFormat, type LineIcon } from '@patch/wire/rows';
import { OpenableLink } from '../../components/OpenableLink.js';
import { Markdown } from '../../components/Markdown.js';
import { approvalWord } from '../../lib/approvalModes.js';
import { formatClock } from '../../lib/formatDateTime.js';
import { formatReset } from '../../lib/usage.js';
import { type ChatEventEntry } from '@patch/client';
import { CallReplyCard } from './NoticeLines.js';
import { WebhookSubscriptionCard } from './WebhookSubscriptionCard.js';
import { useLineActions, type LineAction } from './lineActions.js';
import { GoalLine } from './GoalLine.js';

export const ICONS: Record<LineIcon, LucideIcon> = {
  compact: Minimize2,
  shield: Shield,
  swap: ArrowLeftRight,
  link: Link2,
  unplug: Unplug,
  target: Target,
  zap: Zap,
  clock: Clock,
  eye: Eye,
  list: ListChecks,
  check: CircleCheck,
  x: CircleX,
  pad: LayoutPanelTop,
  flag: Flag,
  bot: Bot,
  terminal: SquareTerminal,
  return: CornerDownLeft,
  phone: Phone,
  note: StickyNote,
  info: Info,
};

const FORMAT: LineFormat = {
  clock: formatClock,
  reset: (ms) => formatReset(ms),
  approval: approvalWord,
};

function Body({ body }: { body: LineBody }): JSX.Element {
  if (body.format === 'figures') {
    return (
      <dl className="compaction-figures">
        {body.rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  return body.format === 'markdown' ? (
    <div className="content md">
      <Markdown content={body.text} />
    </div>
  ) : (
    <code>{body.text}</code>
  );
}

function ActionControl({ action }: { action: LineAction }): JSX.Element {
  return action.opens !== undefined ? (
    <OpenableLink className="sl-action" opens={action.opens} data-testid={action.testid}>
      {action.label}
    </OpenableLink>
  ) : (
    <button
      type="button"
      className="sl-action"
      data-testid={action.testid}
      disabled={action.disabled ?? false}
      onClick={action.onClick}
    >
      {action.label}
    </button>
  );
}

/** One thing the chat says that is neither message nor reply: an icon, a label, a quiet detail. */
export const SystemLine = memo(function SystemLine(props: SystemLineProps): JSX.Element {
  const { line } = props;
  return line.type === 'goal' && goalLineIsEvent(line) ? (
    <GoalLine line={line} chatId={props.chatId} format={FORMAT} />
  ) : (
    <PlainLine {...props} />
  );
});

interface SystemLineProps {
  line: Exclude<Line, { type: 'call_reply' }>;
  chatId: string;
}

function PlainLine({ line, chatId }: SystemLineProps): JSX.Element {
  const view = describeLine(line, FORMAT);
  const actions = useLineActions(line, chatId);
  const [open, setOpen] = useState(false);
  const Icon = ICONS[view.icon];
  const text = (
    <>
      <Icon aria-hidden />
      <span className="sl-label">{view.label}</span>
      {view.detail !== undefined ? <span className="sl-detail">{view.detail}</span> : null}
    </>
  );
  return (
    <div className={`sysline ${view.tone}`} data-testid="system-line" data-line-type={line.type}>
      <div className="sl-row">
        {view.body ? (
          <button
            type="button"
            className="sl-main"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {text}
            <ChevronRight className={`sl-chev${open ? ' open' : ''}`} aria-hidden />
          </button>
        ) : (
          <span className="sl-main">{text}</span>
        )}
        {actions.map((action) => (
          <ActionControl key={action.testid} action={action} />
        ))}
      </div>
      {view.body && open ? (
        <div className="sl-body" data-testid="system-line-body">
          <Body body={view.body} />
        </div>
      ) : null}
    </div>
  );
}

/** A run of lines, drawn as one group. */
export function SystemLines({
  entries,
  chatId,
}: {
  entries: readonly ChatEventEntry[];
  chatId: string;
}): JSX.Element {
  return (
    <div className="sysline-group">
      {entries.map((e) => {
        const line = e.line!;
        if (line.type === 'webhook_subscription') {
          return <WebhookSubscriptionCard key={e.key} line={line} />;
        }
        return line.type === 'call_reply' ? (
          <CallReplyCard key={e.key} reply={line} />
        ) : (
          <SystemLine key={e.key} line={line} chatId={chatId} />
        );
      })}
    </div>
  );
}
