import type { JSX } from 'react';
import { useCallback, useContext, useEffect, useState } from 'react';
import { toolSource } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { toolCallSummary } from '../../../lib/toolSummary.js';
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

/**
 * The tool_result at `i + 1` belonging to the tool_call at `i`, or undefined
 * if the call has no result yet (still running) or the next entry is somebody
 * else's. Matched on `callId` — the id the host pairs them with on the wire
 * (`ChatToolCallEvent.callId` / `ChatToolResultEvent.callId`) — so an
 * interleaved run can never fold the wrong result into a call.
 */
/**
 * This call's own result, wherever it landed.
 *
 * `pairedResult` takes the result immediately after the call, which is what a
 * lone call looks like. A BATCH does not: the agent emits every call and then
 * every result, so `[call a, call b, result a, result b]` leaves no call
 * adjacent to its own result. That is the ordinary case rather than the odd one
 * — agents batch constantly — and for `view_file` it decides whether the file is
 * rendered at all, so the result is matched by `callId` across the range.
 */
export function resultIndexFor(
  timeline: ChatEventEntry[],
  call: ChatEventEntry,
  i: number,
  to: number,
): number {
  if (!call.callId) return -1;
  for (let j = i + 1; j < to; j++) {
    const next = timeline[j];
    if (next?.kind === 'tool_result' && next.callId === call.callId) return j;
  }

  return -1;
}

export function pairedResult(
  timeline: ChatEventEntry[],
  i: number,
  to: number,
): ChatEventEntry | undefined {
  const call = timeline[i];
  const next = timeline[i + 1];
  if (!call || !next || i + 1 >= to) return undefined;
  if (next.kind !== 'tool_result') return undefined;
  if (!call.callId || call.callId !== next.callId) return undefined;
  return next;
}

// Generic key/value formatting for a tool call's args or a tool result's
// payload. spec/14 only requires "click to expand full args + result" — it
// doesn't mandate a raw JSON dump, and a wall of braces/quotes is hard to
// scan. Each field gets its own `key: value` row; a nested object/array
// recurses into its own indented field list rather than collapsing back to a
// JSON blob. Renders nothing for `null`/`undefined`/`{}` (no empty dl), which
// keeps the "toolArgs entirely omitted" case an empty detail pane rather than
// literal "{}" text.
//
// spec/14 § Tool calls — an image content block (e.g. from `Read` loading a
// screenshot) renders as the actual picture instead of recursing into its
// `source.data` field and dumping a wall of base64 text (User: "is it trying
// to show an image?" — it wasn't; now it does).
export function ToolFields({ value }: { value: unknown }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  if (value === null || value === undefined) return <></>;
  const blob = asBlobRef(value);
  if (blob) return <ToolBlobBody blob={blob} />;
  const image = imageDataUri(value, chatId);
  if (image) return <ToolImage {...image} />;
  if (typeof value !== 'object') {
    return <span className="tool-field-scalar">{formatFieldScalar(value)}</span>;
  }
  // An array's positions are not field names. Labelling them printed a literal
  // "0:" / "1:" above every element — most visibly under a `Read` image result,
  // whose payload is the two-element content array [text, image] (User: "0:
  // artifact"). Elements stack unlabelled; only real object keys get a <dt>.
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
  return <>{formatFieldScalar(value)}</>;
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

/**
 * A tool result whose body replay deliberately left in the blob store
 * (spec/04 § History — blobs). The row shows what it always showed — the
 * start of the text — and fetches the rest only if asked. Most of these are
 * never opened, which is the entire reason the body is not sent.
 *
 * NO FALLBACK: a failed fetch says so and stays failed. Quietly showing the
 * preview as though it were the whole result would turn a truncated tool
 * output into something that reads complete.
 */
function ToolBlobBody({ blob }: { blob: ToolBlobRef }): JSX.Element {
  const chatId = useContext(BlobChatIdContext);
  const [state, setState] = useState<
    { phase: 'loading' } | { phase: 'done'; value: unknown } | { phase: 'failed'; error: string }
  >({ phase: 'loading' });

  const load = useCallback((): void => {
    if (chatId === null) return;
    setState({ phase: 'loading' });
    fetch(blobUrl(chatId, blob.$blob))
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
        return r.json() as Promise<unknown>;
      })
      .then((value) => setState({ phase: 'done', value }))
      .catch((err: unknown) =>
        setState({ phase: 'failed', error: err instanceof Error ? err.message : String(err) }),
      );
  }, [chatId, blob.$blob]);

  // Fetched on MOUNT, and this only mounts when the row is opened — the
  // detail pane is `{open ? … : null}`. So opening a row reads like opening a
  // row: no second click to see what the tool actually said. Nothing is
  // fetched for the rows nobody opens, which is the entire point of replay
  // not sending the bodies. The sha is the content, so the response is
  // `immutable` and reopening the row costs nothing.
  useEffect(() => load(), [load]);

  if (state.phase === 'done') return <ToolFields value={state.value} />;

  return (
    <div className="tool-blob" data-testid="tool-blob">
      {blob.preview ? <span className="tool-field-scalar">{blob.preview}</span> : null}
      {state.phase === 'failed' ? (
        <>
          <span className="tool-blob-error" data-testid="tool-blob-error">
            Could not load the rest: {state.error}
          </span>
          {/* NO FALLBACK: the preview stays visible but is never passed off as
              the whole result — there is always something saying it is not. */}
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
