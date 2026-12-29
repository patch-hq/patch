import { problemText } from '@patch/client';
import { LoadState } from './LoadState.js';
import { useQueryView } from '../lib/useQueryView.js';
// ContextPanel — "What the agent received": everything a chat's agent was handed, by where it came
// from, with how much Patch knows about each piece. Opened from the chat's ⋯ menu.
// It is its own column on the right, like the Tools panel.
//
// Patch's own prompts link to their entry in Settings → Prompts. A user's file shows its path and
// its text, fetched from the chat's host through the server on request (a host that is offline says
// so). A third party's tool or server shows where it came from. What Patch cannot see is marked as
// not visible, and a capture that failed says why: nothing is shown as empty and fine.

import { useCloseOnEscape } from '../lib/dismissOnClickOff.js';
import { useEffect, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  PROMPT_CATALOGUE,
  type ContextItem,
  gradeChip,
  groupContext,
  ownerLabel,
  sizeLabel,
} from '@patch/wire';
import { api } from '../api/rest.js';
import { focusedChatId } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { ColumnDivider } from './ColumnDivider.js';
import { CloseIcon } from './icons.js';
import { OpenableLink } from './OpenableLink.js';
import { Tag } from './Tag.js';
import { Select } from './Select.js';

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
  useCloseOnEscape(target !== null, () => close(null));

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
            className="icon-btn tools-sidebar-close"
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
  // Now, or the capture in force at a record position.
  const [atSeq, setAtSeq] = useState<number | undefined>(openedAt);
  useEffect(() => setAtSeq(openedAt), [openedAt]);
  const query = useQuery({
    queryKey: ['chat-context', chatId, atSeq ?? 'now'],
    queryFn: () => api.chatContext(chatId, atSeq),
    refetchInterval: 15_000,
  });

  const read = useQueryView(query, ['chat-context', chatId, atSeq ?? 'now']);
  if (!query.data) {
    return (
      <LoadState
        view={read.view}
        failed={{ text: `Context details unavailable: ${problemText(query.error)}` }}
        onRetry={read.retry}
      />
    );
  }
  const { context, captures } = query.data;
  const sections = context ? groupContext(context.manifest) : [];

  return (
    <div className="tools-scroll" data-testid="context-body">
      {captures.length > 1 || atSeq !== undefined ? (
        <Select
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
        </Select>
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
    </div>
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
          <Tag data-testid={`context-item-${item.id}-owner`}>{ownerLabel(item.owner)}</Tag>
          <Tag
            tone={chip.tone === 'ok' ? 'accent' : undefined}
            data-testid={`context-item-${item.id}-grade`}
          >
            {chip.label}
          </Tag>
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
  const read = useQueryView(text, ['chat-context-text', chatId, hash]);
  if (text.data === undefined) {
    return (
      <LoadState view={read.view} failed={{ text: problemText(text.error) }} onRetry={read.retry} />
    );
  }
  return (
    <pre className="ctx-text" data-testid={testid}>
      {text.data}
    </pre>
  );
}
