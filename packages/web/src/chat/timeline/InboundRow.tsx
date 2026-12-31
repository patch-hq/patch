// A message that reached this chat from somewhere other than the person (spec/14 § Messages not
// from you): another chat's `patch_send_to`, or a turn Patch started itself. One collapsed row
// with a chip saying which ("From" / "Automatic"), the name, a one-line summary and the time;
// it opens to the whole message, and to each note that came with it (a batch of finished chats).

import { Fragment, useState, type JSX } from 'react';
import { ChevronRight, CornerDownRight, Webhook } from 'lucide-react';
import {
  inboundChip,
  inboundItems,
  inboundItemSummary,
  inboundNames,
  inboundSummary,
  type Inbound,
  type InboundEvent,
  type InboundItem,
} from '@patch/wire/rows';
import { useChatName } from '../../components/AgentMessageCard.js';
import { LinkedText } from '../../components/LinkedText.js';
import { Markdown } from '../../components/Markdown.js';
import { OpenableButton } from '../../components/OpenableLink.js';
import { formatClock } from '../../lib/formatDateTime.js';
import { type ChatEventEntry } from '@patch/client';
import { ICONS } from './SystemLine.js';
import { Tag } from '../../components/Tag.js';

function Item({ item }: { item: InboundItem }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <li className="inbound-item" data-testid="inbound-item">
      <button
        type="button"
        className="inbound-item-row"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="inbound-item-label">{item.label}</span>
        <span className="inbound-item-sum">{inboundItemSummary(item)}</span>
      </button>
      {open ? (
        <div className="inbound-item-text">
          <LinkedText text={item.text} />
        </div>
      ) : null}
    </li>
  );
}

const FIELDS = [
  ['From', 'from'],
  ['Subject', 'subject'],
  ['Preview', 'preview'],
] as const;

/** A webhook request as the fields a person reads, with the request whole behind "Full event". */
function EventFields({ event }: { event: InboundEvent }): JSX.Element {
  const [raw, setRaw] = useState(false);
  const shown = FIELDS.filter(([, key]) => event[key] !== undefined);
  return (
    <>
      {shown.length > 0 ? (
        <dl className="event-fields" data-testid="event-fields">
          {shown.map(([label, key]) => (
            <Fragment key={key}>
              <dt>{label}</dt>
              <dd>
                <LinkedText text={event[key] ?? ''} />
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      <button
        type="button"
        className="raw-toggle"
        aria-expanded={raw}
        data-testid="event-raw-toggle"
        onClick={() => setRaw((r) => !r)}
      >
        Full event
      </button>
      {raw ? (
        <pre className="inbound-payload" data-testid="inbound-payload">
          <LinkedText text={event.raw} />
        </pre>
      ) : null}
    </>
  );
}

function FromName({ chatId, title }: { chatId: string; title: string | null }): JSX.Element {
  return <>{useChatName(chatId, title)}</>;
}

export function InboundRow({
  inbound,
  notes = [],
  at,
}: {
  inbound: Inbound;
  /** The notes that arrived with the message. */
  notes?: readonly ChatEventEntry[];
  at?: number | undefined;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const items = inboundItems(notes);
  const event = inbound.kind === 'automatic' ? inbound.event : undefined;
  const Icon = inbound.kind === 'from' ? CornerDownRight : event ? Webhook : ICONS[inbound.icon];
  const summary = items.length > 0 ? inboundNames(items) : inboundSummary(inbound);
  return (
    <div
      className={`inbound${open ? ' open' : ''}`}
      data-testid="inbound-row"
      data-kind={inbound.kind}
    >
      <button
        type="button"
        className="inbound-row"
        aria-expanded={open}
        data-testid="inbound-toggle"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon className="inbound-icon" aria-hidden />
        <Tag data-testid="inbound-chip">{inboundChip(inbound)}</Tag>
        <span className="inbound-name" data-testid="inbound-name">
          {inbound.kind === 'from' ? (
            <FromName chatId={inbound.chatId} title={inbound.title} />
          ) : (
            inbound.what
          )}
        </span>
        <span className="inbound-sum">{summary}</span>
        {at !== undefined ? <span className="inbound-time">{formatClock(at)}</span> : null}
        <ChevronRight className="inbound-chev" aria-hidden />
      </button>
      {open ? (
        <div className="inbound-body" data-testid="inbound-body">
          {items.length > 0 ? (
            <ul className="inbound-items">
              {items.map((item, i) => (
                <Item key={i} item={item} />
              ))}
            </ul>
          ) : null}
          {event ? (
            <EventFields event={event} />
          ) : (
            <div className="content md">
              <Markdown content={inbound.kind === 'from' ? inbound.message : inbound.body} />
            </div>
          )}
          {inbound.kind === 'from' ? (
            <OpenableButton
              opens={{ kind: 'chat', chatId: inbound.chatId }}
              className="inbound-open"
              data-testid="inbound-open-chat"
            >
              Open chat
            </OpenableButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
