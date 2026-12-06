import type { JSX } from 'react';
import { useState } from 'react';
import { OpenableButton } from '../../components/OpenableLink.js';
import { type TodoCardItem, type AttachmentRef } from '@patch/wire';
import { isVoiceTool } from '@patch/wire';
import type { ChatEventEntry, LocalAttachment } from '../../stores/chatStore.js';
import { artifactDescriptor, openArtifact } from '../../lib/openArtifact.js';
import { PadCard, padIdOfArtifact } from '../../components/PadCard.js';
import { FileText, LayoutTemplate, Check } from 'lucide-react';
import { McpAppCard } from '../../components/McpAppCard.js';
import { parseMcpToolName } from '../../lib/mcpApps.js';
import { ImageLightbox } from '../../components/ImageLightbox.js';
import { thumbUrl } from '../../lib/thumbUrl.js';
import { CopyImageButton } from './messageParts.js';

// A page the agent published with `patch_artifact` (spec/14 § Artifacts).
// Title + source file, nothing else; clicking shows it in the web panel
// (desktop) or a new tab (browser).
export function ArtifactCard({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const padId = padIdOfArtifact(entry.artifactId);
  if (padId !== null) {
    return <PadCard padId={padId} title={entry.artifactTitle ?? padId} chatId={chatId} />;
  }
  const url = entry.artifactUrl ?? '';
  return (
    <OpenableButton
      opens={artifactDescriptor(url, chatId)}
      className="artifact-card"
      data-testid="artifact-card"
      onOpen={() => openArtifact(url, chatId)}
    >
      <LayoutTemplate size={16} aria-hidden />
      <span className="artifact-title">{entry.artifactTitle}</span>
      <span className="artifact-path">{entry.artifactPath}</span>
    </OpenableButton>
  );
}

// Inline attachments carried by a user turn (spec/14 § Composer — "render
// inline in the stream"). Images render as pictures, other files as chips
// linking to the served copy. The URL is built from the chatId + ref id, so a
// persisted message and an optimistic echo render identically.
// A turn sent from this browser passes its LOCAL files instead (an image drawn
// from its object URL) plus, once they have uploaded, the matching `refs`
// (index for index): an image keeps showing the local copy, a file chip links
// to the served copy — and to nothing until there is one.
export function MessageAttachments({
  chatId,
  attachments,
  refs,
}: {
  chatId: string;
  attachments: AttachmentRef[] | LocalAttachment[];
  refs?: AttachmentRef[];
}): JSX.Element {
  // spec/14 § Composer — tapping an inline image opens an IN-APP zoomable
  // lightbox, never a new browser tab. Non-image files still open their served
  // copy (there's nothing to zoom).
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null);
  return (
    <div className="msg-attachments" data-testid="msg-attachments">
      {attachments.map((att: AttachmentRef | LocalAttachment, i) => {
        const ref = 'id' in att ? att : refs?.[i];
        const served =
          ref === undefined
            ? undefined
            : `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(ref.id)}`;
        const itemKey = `${i}-${att.name}`;
        if (att.kind === 'image') {
          const url = 'id' in att ? served! : att.url!;
          return (
            <span key={itemKey} className="msg-attachment-img-wrap">
              <button
                type="button"
                className="msg-attachment-img-btn"
                data-testid="msg-attachment-img"
                aria-label={`View ${att.name}`}
                onClick={() => setLightbox({ url, alt: att.name })}
              >
                <img className="msg-attachment-img" src={thumbUrl(url)} alt={att.name} />
              </button>
              <CopyImageButton url={url} className="img-copy-overlay" />
            </span>
          );
        }
        return (
          <a
            key={itemKey}
            className="msg-attachment-file"
            {...(served !== undefined ? { href: served } : { 'aria-disabled': true })}
            target="_blank"
            rel="noreferrer"
            data-testid="msg-attachment-file"
          >
            <FileText size={14} aria-hidden />
            {att.name}
          </a>
        );
      })}
      {lightbox ? (
        <ImageLightbox url={lightbox.url} alt={lightbox.alt} onClose={() => setLightbox(null)} />
      ) : null}
    </div>
  );
}

/**
 * The MCP App cards (SEP-1865) for the calls in a run of entries: one per MCP
 * tool call that has its result. Each draws nothing unless its tool declares a
 * UI, so they sit outside a collapsed run, where the user can see them.
 */
export function mcpAppCards(entries: ChatEventEntry[], chatId: string): JSX.Element[] {
  const out: JSX.Element[] = [];
  entries.forEach((e, i) => {
    if (e.kind !== 'tool_call' || isVoiceTool(e.tool) || parseMcpToolName(e.tool) === null) return;
    const paired = e.callId
      ? entries.find((r) => r.kind === 'tool_result' && r.callId === e.callId)
      : undefined;
    if (!paired) return;
    out.push(<McpAppCard key={`app-${e.seq}-${i}`} chatId={chatId} call={e} result={paired} />);
  });
  return out;
}

export function TodoCard({ items }: { items: TodoCardItem[] }): JSX.Element {
  return (
    <ul className="todo-card" data-testid="todo-card" aria-label="Plan">
      {items.map((t, i) => (
        <li key={i} className="todo-card-item" data-testid="todo-card-item" data-status={t.status}>
          <span className="todo-card-mark" aria-hidden>
            {t.status === 'completed' ? <Check size={12} strokeWidth={3} /> : null}
          </span>
          <span className="todo-card-text">{t.text}</span>
        </li>
      ))}
    </ul>
  );
}
