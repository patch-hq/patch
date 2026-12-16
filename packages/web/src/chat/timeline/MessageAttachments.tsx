import type { JSX } from 'react';
import { useState } from 'react';
import { OpenableButton } from '../../components/OpenableLink.js';
import { type TodoCardItem, type AttachmentRef } from '@patch/wire';
import { isVoiceTool } from '@patch/wire';
import type { ChatEventEntry, LocalAttachment } from '../../stores/chatStore.js';
import { artifactRef } from '../../lib/artifactRef.js';
import { PadCard, padIdOfArtifact } from '../../components/PadCard.js';
import { ViewCard, viewIdOfArtifact } from '../../components/ViewCard.js';
import { FileText, LayoutTemplate, Check } from 'lucide-react';
import { McpAppCard } from '../../components/McpAppCard.js';
import { parseMcpToolName } from '../../lib/mcpApps.js';
import { ImageLightbox } from '../../components/ImageLightbox.js';
import { thumbUrl } from '../../lib/thumbUrl.js';
import { CopyImageButton } from './messageParts.js';
import { serverUrl } from '../../lib/serverOrigin.js';

// A page the agent published with `patch_artifact`.
export function ArtifactCard({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const padId = padIdOfArtifact(entry.artifactId);
  if (padId !== null) {
    return <PadCard padId={padId} title={entry.artifactTitle ?? padId} />;
  }
  const viewId = viewIdOfArtifact(entry.artifactId);
  if (viewId !== null) {
    return <ViewCard viewId={viewId} title={entry.artifactTitle ?? viewId} chatId={chatId} />;
  }
  const url = entry.artifactUrl ?? '';
  return (
    <OpenableButton
      opens={artifactRef(url, chatId)}
      intent="add"
      className="artifact-card"
      data-testid="artifact-card"
    >
      <LayoutTemplate size={16} aria-hidden />
      <span className="artifact-title">{entry.artifactTitle}</span>
      <span className="artifact-path">{entry.artifactPath}</span>
    </OpenableButton>
  );
}

// Inline attachments carried by a user turn.
export function MessageAttachments({
  chatId,
  attachments,
  refs,
}: {
  chatId: string;
  attachments: AttachmentRef[] | LocalAttachment[];
  refs?: AttachmentRef[];
}): JSX.Element {
  // Tapping an inline image opens an IN-APP zoomable lightbox, never a new browser tab.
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
                <img className="msg-attachment-img" src={serverUrl(thumbUrl(url))} alt={att.name} />
              </button>
              <CopyImageButton url={url} className="img-copy-overlay" />
            </span>
          );
        }
        return (
          <a
            key={itemKey}
            className="msg-attachment-file"
            {...(served !== undefined ? { href: serverUrl(served) } : { 'aria-disabled': true })}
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

/** The MCP App cards (SEP-1865) for a run of calls: one per MCP tool call that has its result. */
export function mcpAppCards(
  runs: readonly { call: ChatEventEntry; result?: ChatEventEntry | undefined }[],
  chatId: string,
): JSX.Element[] {
  const out: JSX.Element[] = [];
  for (const { call, result } of runs) {
    if (!result || isVoiceTool(call.tool) || parseMcpToolName(call.tool) === null) continue;
    out.push(<McpAppCard key={`app-${call.key}`} chatId={chatId} call={call} result={result} />);
  }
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
