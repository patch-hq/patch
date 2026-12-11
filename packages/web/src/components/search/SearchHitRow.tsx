import { memo, type JSX } from 'react';
import { highlightSegments, type ChatSearchHit, type ChatSearchRange } from '@patch/wire';
import { hrefOf } from '../../layout/url.js';
import { hitMeta, searchHitSeq, shortAge } from '../../lib/chatSearch.js';
import { useOpenable } from '../../lib/useOpenable.js';

function Marked({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly ChatSearchRange[];
}): JSX.Element {
  return (
    <>
      {highlightSegments(text, ranges).map((seg, i) =>
        seg.marked ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
      )}
    </>
  );
}

/** One search result: the title, the matched message, and where the chat lives. */
export const SearchHitRow = memo(function SearchHitRow({
  hit,
  active,
}: {
  hit: ChatSearchHit;
  active: boolean;
}): JSX.Element {
  const seq = searchHitSeq(hit);
  const open = useOpenable({ kind: 'chat', chatId: hit.chatId }, 'here', seq);
  const title = hit.name ?? hit.preview ?? 'New chat';
  const meta = hitMeta(hit);
  return (
    <>
      <a
        href={hrefOf({ kind: 'chat', chatId: hit.chatId }, seq)}
        className={`sr-hit${active ? ' active' : ''}`}
        data-testid="chat-search-hit"
        data-chat-id={hit.chatId}
        onClick={open.onClick}
        onAuxClick={open.onAuxClick}
        onContextMenu={open.onContextMenu}
      >
        <span className="sr-title">
          {hit.name !== null ? <Marked text={hit.name} ranges={hit.nameHighlights} /> : title}
        </span>
        <span className="sr-when">{shortAge(hit.lastUpdated)}</span>
        {hit.snippet !== null ? (
          <span className="sr-snip" data-testid="chat-search-snippet">
            {hit.snippet.role === 'user' ? <span className="sr-tag">You: </span> : null}
            <Marked text={hit.snippet.text} ranges={hit.snippet.highlights} />
          </span>
        ) : null}
        <span className="sr-meta">
          {meta.folder}
          {meta.group !== null ? (
            <>
              {' · '}
              <span className="sr-tag">{meta.group}</span>
            </>
          ) : null}
          {meta.matches !== null ? ` · ${meta.matches}` : null}
        </span>
      </a>
      {open.menu}
    </>
  );
});
