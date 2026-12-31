import type { JSX } from 'react';
import { useCallback, useContext, useEffect, useState } from 'react';
import { toolSource } from '@patch/wire';
import { requestResponse, type ChatEventEntry } from '@patch/client';
import { toolCallSummary } from '@patch/wire/rows';
import { LinkedText } from '../../../components/LinkedText.js';
import { ToolDisclosure } from '../../../components/ToolDisclosure.js';
import { chatNameOf } from '../timelineShared.js';
import {
  BlobChatIdContext,
  ToolImage,
  asBlobRef,
  blobUrl,
  formatBytes,
  imageDataUri,
  type ToolBlobRef,
} from './blobs.js';

// Generic key/value formatting for a tool call's args or a tool result's payload.
export function ToolFields({ value }: { value: unknown }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  if (value === null || value === undefined) return <></>;
  const blob = asBlobRef(value);
  if (blob) return <ToolBlobBody blob={blob} />;
  const image = imageDataUri(value, chatId);
  if (image) return <ToolImage {...image} />;
  if (typeof value !== 'object') {
    return (
      <span className="tool-field-scalar">
        <LinkedText text={formatFieldScalar(value)} />
      </span>
    );
  }
  // An array's positions are not field names.
  if (Array.isArray(value)) {
    if (value.length === 0) return <></>;
    return (
      <div className="tool-field-list" data-testid="tool-field-list">
        {value.map((v, i) => (
          <div className="tool-field-item" key={i}>
            <ToolFieldValue value={v} />
          </div>
        ))}
      </div>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <></>;
  return (
    <dl className="tool-fields">
      {entries.map(([key, v]) => (
        <div className="tool-field-row" key={key}>
          <dt className="tool-field-key">{key}</dt>
          <dd className="tool-field-value">
            <ToolFieldValue value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One field's value: a picture, a nested field list, or a scalar. */
function ToolFieldValue({ value }: { value: unknown }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  const image = imageDataUri(value, chatId);
  if (image) return <ToolImage {...image} />;
  if (value !== null && typeof value === 'object') return <ToolFields value={value} />;
  return <LinkedText text={formatFieldScalar(value)} />;
}

function formatFieldScalar(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return String(v);
  return JSON.stringify(v);
}

export function ToolResult({ entry }: { entry: ChatEventEntry }): JSX.Element {
  return (
    <ToolDisclosure
      testid="tool-result"
      state={entry.toolIsError ? 'failed' : 'done'}
      source={toolSource(entry.tool)}
      summary={toolCallSummary(entry.tool, undefined, chatNameOf, true)}
      detail={<ToolFields value={entry.toolResult} />}
    />
  );
}

/** A tool result whose body replay deliberately left in the blob store. */
function ToolBlobBody({ blob }: { blob: ToolBlobRef }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  const [state, setState] = useState<
    { phase: 'loading' } | { phase: 'done'; value: unknown } | { phase: 'failed'; error: string }
  >({ phase: 'loading' });

  const load = useCallback((): void => {
    if (chatId === null) return;
    setState({ phase: 'loading' });
    requestResponse(blobUrl(chatId, blob.$blob))
      .then((r) => r.json() as Promise<unknown>)
      .then((value) => setState({ phase: 'done', value }))
      .catch((err: unknown) =>
        setState({ phase: 'failed', error: err instanceof Error ? err.message : String(err) }),
      );
  }, [chatId, blob.$blob]);

  // Fetched on mount, and this mounts only when the row is opened, so unopened rows fetch nothing.
  useEffect(() => load(), [load]);

  if (state.phase === 'done') return <ToolFields value={state.value} />;

  return (
    <div className="tool-blob" data-testid="tool-blob">
      {blob.preview ? (
        <span className="tool-field-scalar">
          <LinkedText text={blob.preview} />
        </span>
      ) : null}
      {state.phase === 'failed' ? (
        <>
          <span className="tool-blob-error" data-testid="tool-blob-error">
            Could not load the rest: {state.error}
          </span>
          {/* NO FALLBACK: the preview stays visible but is never passed off as the whole result — there is always something saying it is not. */}
          <button
            type="button"
            className="tool-blob-load"
            data-testid="tool-blob-load"
            onClick={load}
          >
            Retry ({formatBytes(blob.bytes)})
          </button>
        </>
      ) : (
        <span className="tool-blob-load" data-testid="tool-blob-load">
          Loading {formatBytes(blob.bytes)}…
        </span>
      )}
    </div>
  );
}
