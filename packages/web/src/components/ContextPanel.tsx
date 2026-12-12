// ContextPanel — "What the agent received": everything a chat's agent was handed, by where it came
// from, with how much Patch knows about each piece. Opened from the chat's ⋯ menu, and from a goal
// row's ruling. It is its own column on the right, like the Tools panel.
//
// Patch's own prompts link to their entry in Settings → Prompts. A user's file shows its path and
// its text, fetched from the chat's host through the server on request (a host that is offline says
// so). A third party's tool or server shows where it came from. What Patch cannot see is marked as
// not visible, and a capture that failed says why: nothing is shown as empty and fine.

import { useEffect, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PROMPT_CATALOGUE, type ContextItem } from '@patch/wire';
import { api, type ChatContextAnswer } from '../api/rest.js';
import { focusedChatId } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import {
  gradeChip,
  groupContext,
  ownerLabel,
  sizeLabel,
  type GradeChip,
} from '../lib/contextView.js';
import { problemText } from '../routes/settings/sharedWrite.js';
import { ColumnDivider } from './ColumnDivider.js';
import { CloseIcon } from './icons.js';
import { OpenableLink } from './OpenableLink.js';

type Ruling = ChatContextAnswer['judgeRulings'][number];

export function ContextPanel(): JSX.Element | null {
  const target = useUiStore((s) => s.contextPanel);
  const close = useUiStore((s) => s.openContextPanel);
  const width = useUiStore((s) => s.toolsPanelWidth);
  const setWidth = useUiStore((s) => s.setToolsPanelWidth);
  const resetWidth = useUiStore((s) => s.resetToolsPanelWidth);
  const focusedChat = useLayoutStore((s) => focusedChatId(s));

  // The column belongs to the chat it was opened for: leaving that chat closes it.
  useEffect(() => {
    if (target !== null && target.chatId !== focusedChat) close(null);
  }, [target, focusedChat, close]);
  useEffect(() => {
    if (target === null) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, close]);

  if (target === null || target.chatId !== focusedChat) return null;
  return (
    <>
      <ColumnDivider
        side="right"
        width={width}
        onResize={setWidth}
        onReset={resetWidth}
        testId="context-divider"
      />
      <section
        className="tools-sidebar ctx-panel"
        data-testid="context-panel"
        aria-label="What the agent received"
        style={{ width }}
      >
        <div className="tools-sidebar-head">
          <h2 className="tools-sidebar-title">What the agent received</h2>
          <button
            type="button"
            className="tools-sidebar-close"
            data-testid="context-panel-close"
            aria-label="Close"
            title="Close"
            autoFocus
            onClick={() => close(null)}
          >
            <CloseIcon />
          </button>
        </div>
        <ContextBody chatId={target.chatId} openedAt={target.seq} />
      </section>
    </>
  );
}

function ContextBody({
  chatId,
  openedAt,
}: {
  chatId: string;
  openedAt: number | undefined;
}): JSX.Element {
  // Now, or the capture in force at a record position (a goal row's ruling).
  const [atSeq, setAtSeq] = useState<number | undefined>(openedAt);
  useEffect(() => setAtSeq(openedAt), [openedAt]);
  const query = useQuery({
    queryKey: ['chat-context', chatId, atSeq ?? 'now'],
    queryFn: () => api.chatContext(chatId, atSeq),
    refetchInterval: 15_000,
  });

  if (query.error) {
    return (
      <p className="set-warning" role="alert" data-testid="context-error">
        Context details unavailable: {problemText(query.error)}
      </p>
    );
  }
  if (!query.data) return <p className="ctx-note">Loading</p>;
  const { context, captures, judgeRulings } = query.data;
  const sections = context ? groupContext(context.manifest) : [];
  const rulings = [...judgeRulings].reverse().slice(0, 10);
  // The ruling a goal row opened this at: the latest one at or before it.
  const focused =
    openedAt === undefined ? undefined : judgeRulings.filter((r) => r.seq <= openedAt).at(-1);

  return (
    <div className="tools-scroll" data-testid="context-body">
      {captures.length > 1 || atSeq !== undefined ? (
        <select
          aria-label="Capture"
          data-testid="context-capture"
          value={atSeq ?? 'now'}
          onChange={(e) => setAtSeq(e.target.value === 'now' ? undefined : Number(e.target.value))}
        >
          <option value="now">Now</option>
          {captures.map((c) => (
            <option key={c.seq} value={c.seq}>
              At {c.seq} · {new Date(c.capturedAt).toLocaleString()}
            </option>
          ))}
        </select>
      ) : null}
      {context === null ? (
        <p className="ctx-note" data-testid="context-none">
          Nothing captured for this chat yet
        </p>
      ) : context.manifest.error !== undefined ? (
        <p className="set-warning" role="alert" data-testid="context-unavailable">
          Context details unavailable: {context.manifest.error}
        </p>
      ) : null}
      {sections.map(({ group, items }) => (
        <section className="tools-group" key={group} data-testid={`context-group-${group}`}>
          <h3 className="tools-group-title">{group}</h3>
          <ul className="tools-list">
            {items.map((item) => (
              <ItemRow key={item.id} chatId={chatId} item={item} />
            ))}
          </ul>
        </section>
      ))}
      {rulings.length > 0 ? (
        <section className="tools-group" data-testid="context-group-judge">
          <h3 className="tools-group-title">Goal judge</h3>
          <ul className="tools-list">
            {rulings.map((r) => (
              <RulingRow
                key={r.rulingId}
                chatId={chatId}
                ruling={r}
                open={focused?.rulingId === r.rulingId}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function Chip({ chip, testid }: { chip: GradeChip; testid: string }): JSX.Element {
  return (
    <span className={`vs-chip${chip.tone === 'ok' ? ' on' : ''}`} data-testid={testid}>
      {chip.label}
    </span>
  );
}

/** One thing the agent was handed: what it is, who owns it, how well Patch knows it, and where to read it. */
function ItemRow({ chatId, item }: { chatId: string; item: ContextItem }): JSX.Element {
  const [open, setOpen] = useState(false);
  const chip = gradeChip(item);
  const inCatalogue = item.promptId !== undefined && PROMPT_CATALOGUE.has(item.promptId);
  // An unedited Patch prompt has no stored text: it is the catalogue's own.
  const catalogueText =
    inCatalogue && item.hash === undefined ? PROMPT_CATALOGUE.get(item.promptId!).default : null;
  return (
    <li className="tool-row" data-testid={`context-item-${item.id}`}>
      <div className="tool-row-head">
        <button
          type="button"
          className="ctx-toggle"
          aria-expanded={open}
          data-testid={`context-item-${item.id}-toggle`}
          onClick={() => setOpen(!open)}
        >
          <span className="tool-row-name">{item.label}</span>
        </button>
        <span className="ctx-chips">
          <span className="vs-chip" data-testid={`context-item-${item.id}-owner`}>
            {ownerLabel(item.owner)}
          </span>
          <Chip chip={chip} testid={`context-item-${item.id}-grade`} />
        </span>
      </div>
      {item.error !== undefined ? (
        <p className="set-warning" data-testid={`context-item-${item.id}-error`}>
          Unavailable: {item.error}
        </p>
      ) : null}
      {item.kind === 'not_sent' && item.reason !== undefined ? (
        <p className="tool-row-desc" data-testid={`context-item-${item.id}-reason`}>
          {item.reason}
        </p>
      ) : null}
      {item.source !== '' ? <code className="tool-row-def">{item.source}</code> : null}
      {item.bytes !== undefined ? (
        <span className="tool-row-desc">{sizeLabel(item.bytes)}</span>
      ) : null}
      {inCatalogue ? (
        <OpenableLink
          className="tool-prompt-btn"
          opens={{ kind: 'settings', page: 'prompts', prompt: item.promptId! }}
          data-testid={`context-item-${item.id}-prompt`}
        >
          Open in Prompts
        </OpenableLink>
      ) : null}
      {open && catalogueText !== null ? (
        <pre className="ctx-text" data-testid={`context-item-${item.id}-text`}>
          {catalogueText}
        </pre>
      ) : null}
      {open && item.hash !== undefined ? (
        <Text chatId={chatId} hash={item.hash} testid={`context-item-${item.id}-text`} />
      ) : null}
      {open && catalogueText === null && item.hash === undefined ? (
        <p className="tool-row-desc" data-testid={`context-item-${item.id}-no-text`}>
          {item.kind === 'not_sent'
            ? 'Not sent to this provider'
            : item.grade === 'not_visible'
              ? 'The text is not available to Patch'
              : 'Patch holds no text for this item'}
        </p>
      ) : null}
    </li>
  );
}

/** The text behind a hash, asked of the chat's host through the server; a refusal is shown as the server said it. */
function Text({
  chatId,
  hash,
  testid,
}: {
  chatId: string;
  hash: string;
  testid: string;
}): JSX.Element {
  const text = useQuery({
    queryKey: ['chat-context-text', chatId, hash],
    queryFn: () => api.chatContextText(chatId, hash),
    // The hash is the content: it never goes stale, and a refusal is worth trying again only on demand.
    staleTime: Infinity,
    retry: false,
  });
  if (text.error) {
    return (
      <p className="set-warning" role="alert" data-testid={`${testid}-error`}>
        {problemText(text.error)}
      </p>
    );
  }
  if (text.data === undefined) return <p className="ctx-note">Loading</p>;
  return (
    <pre className="ctx-text" data-testid={testid}>
      {text.data}
    </pre>
  );
}

/** One ruling of the goal judge: what it was asked, by reference. */
function RulingRow({
  chatId,
  ruling,
  open: openedHere,
}: {
  chatId: string;
  ruling: Ruling;
  open: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(openedHere);
  useEffect(() => {
    if (openedHere) setOpen(true);
  }, [openedHere]);
  const id = ruling.rulingId;
  return (
    <li
      className="tool-row"
      data-testid={`context-ruling-${id}`}
      aria-current={openedHere ? 'location' : undefined}
    >
      <div className="tool-row-head">
        <button
          type="button"
          className="ctx-toggle"
          aria-expanded={open}
          data-testid={`context-ruling-${id}-toggle`}
          onClick={() => setOpen(!open)}
        >
          <span className="tool-row-name">{new Date(ruling.at).toLocaleString()}</span>
        </button>
        <span className="ctx-chips">
          <span className="vs-chip">{ruling.strictness}</span>
          <span className="vs-chip on" data-testid={`context-ruling-${id}-grade`}>
            {ruling.error === undefined ? 'Exact' : 'Unavailable'}
          </span>
        </span>
      </div>
      <code className="tool-row-def">
        {ruling.model} · {ruling.tools.join(', ')}
      </code>
      {ruling.error !== undefined ? (
        <p className="set-warning" data-testid={`context-ruling-${id}-error`}>
          Unavailable: {ruling.error}
        </p>
      ) : null}
      <OpenableLink
        className="tool-prompt-btn"
        opens={{ kind: 'settings', page: 'prompts', prompt: 'goal.judge.core' }}
        data-testid={`context-ruling-${id}-prompt`}
      >
        Judge instructions
      </OpenableLink>
      {open && ruling.promptHash !== undefined ? (
        <Text chatId={chatId} hash={ruling.promptHash} testid={`context-ruling-${id}-text`} />
      ) : null}
      {open && ruling.history !== null ? (
        <p className="tool-row-desc" data-testid={`context-ruling-${id}-history`}>
          The chat record through message {ruling.history.throughSeq}
        </p>
      ) : null}
    </li>
  );
}
