// A webhook's request log, or a group's: newest first, with a filter box that narrows it as you
// type and shows how many of the log match, and a row that opens to the whole request.

import { useEffect, useRef, useState, type JSX } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { WebhookReached, WebhookRequest } from '@patch/wire/jobs';
import { ApiError, api } from '../../api/rest.js';
import { formatWhen } from '../../lib/formatDateTime.js';
import { describeApiError } from '../jobs/editor/describeApiError.js';
import { CopyIcon } from './CopyIcon.js';
import { count, oneLine, prettyBody, startOfToday } from './model.js';
import { LoadState } from '../../components/LoadState.js';
import { Tag } from '../../components/Tag.js';
import { useQueryView } from '../../lib/useQueryView.js';

export type LogOf = { address: string } | { group: string };

const PAGE = 20;
const DEBOUNCE_MS = 300;
const logKey = (of: LogOf): string => ('address' in of ? `a:${of.address}` : `g:${of.group}`);

/** How many requests have arrived since midnight, for the page's header. */
export function useTodayCount(of: LogOf): number | undefined {
  const { data } = useQuery({
    queryKey: ['webhook-requests', 'today', logKey(of)],
    queryFn: () => api.webhookRequests(of, { since: startOfToday(), limit: 1 }),
    refetchInterval: 30_000,
  });
  return data?.total;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Woke({ reached }: { reached: readonly WebhookReached[] }): JSX.Element | null {
  if (reached.length === 0) return null;
  return (
    <>
      {reached.map((r) => (
        <Tag key={r.jobId} data-testid="wh-reached">
          {r.name ?? r.jobId}
        </Tag>
      ))}
    </>
  );
}

function Detail({ id }: { id: string }): JSX.Element {
  const read = useQuery({
    queryKey: ['webhook-request', id],
    queryFn: () => api.webhookRequest(id),
  });
  const { data } = read;
  const { view, retry } = useQueryView(read, ['webhook-request', id]);
  const json = useRef<HTMLPreElement>(null);
  if (!data) {
    return (
      <LoadState
        view={view}
        failed={{ text: read.error ? describeApiError(read.error) : '' }}
        onRetry={retry}
      />
    );
  }
  const text = prettyBody(data.body);
  return (
    <div className="wh-detail" data-testid="wh-request-detail">
      <div className="wh-d-box">
        <pre className="wh-d-json" ref={json} data-testid="wh-request-json">
          {text}
        </pre>
        <CopyIcon
          text={text}
          title="Copy request"
          testId="wh-request-copy"
          selectRef={json}
          className="wh-copy"
        />
      </div>
      {data.outcome === 'rejected' ? (
        <div className="wh-d-foot" data-testid="wh-rejected">
          Turned away{data.rejected ? `: ${data.rejected.code}` : ''}
        </div>
      ) : null}
      {data.reached.length > 0 ? (
        <div className="wh-d-foot">
          <span className="wh-muted">Woke</span>
          <Woke reached={data.reached} />
        </div>
      ) : null}
    </div>
  );
}

function Row({
  r,
  sender,
  open,
  onToggle,
}: {
  r: WebhookRequest;
  sender: boolean;
  open: boolean;
  onToggle(): void;
}): JSX.Element {
  return (
    <>
      <button
        type="button"
        className={`wh-ev${sender ? ' wh-ev4' : ''}${open ? ' sel' : ''}`}
        aria-expanded={open}
        data-testid="wh-request-row"
        onClick={onToggle}
      >
        <span className="wh-t">{formatWhen(r.at)}</span>
        {sender ? <span className="wh-f">{r.addressName ?? r.addressId}</span> : null}
        <span className="wh-x wh-pre">{oneLine(r.body) || r.method}</span>
        <span className="wh-chips-end">
          {r.outcome === 'rejected' ? <Tag tone="danger">Turned away</Tag> : null}
          <Woke reached={r.reached} />
        </span>
      </button>
      {open ? <Detail id={r.id} /> : null}
    </>
  );
}

export function RequestLog({ of }: { of: LogOf }): JSX.Element {
  const [text, setText] = useState('');
  const filter = useDebounced(text.trim(), DEBOUNCE_MS);
  const [openId, setOpenId] = useState<string | null>(null);
  const key = logKey(of);

  const log = useInfiniteQuery({
    queryKey: ['webhook-requests', key, filter],
    queryFn: ({ pageParam }) =>
      api.webhookRequests(of, {
        limit: PAGE,
        ...(filter ? { filter } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
    // A filter that does not parse is the user's to fix, not the server's to retry.
    retry: (n, e) => !(e instanceof ApiError && e.status === 400) && n < 2,
  });
  const all = useQuery({
    queryKey: ['webhook-requests', 'all', key],
    queryFn: () => api.webhookRequests(of, { limit: 1 }),
    enabled: filter !== '',
  });

  const logView = useQueryView(log, ['webhook-requests', key, filter]);
  // A refused filter is said beside the box it was typed in; only a down link says something else.
  const filterRefused = log.isError && logView.view !== 'waiting';
  const requests = log.data?.pages.flatMap((p) => p.requests) ?? [];
  const matching = log.data?.pages[0]?.total;
  const total = filter === '' ? matching : all.data?.total;

  return (
    <>
      <label className="wh-flabel" htmlFor="wh-filter">
        Test a filter
      </label>
      <div className="wh-filter">
        <textarea
          id="wh-filter"
          data-testid="wh-filter"
          spellCheck={false}
          wrap="off"
          rows={1}
          placeholder={'payload.app = "Royal Mail"'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {filter !== '' && !log.isError && matching !== undefined && total !== undefined ? (
          <div className="wh-try" data-testid="wh-filter-count">
            <b>
              {count(matching)} of {count(total)}
            </b>
          </div>
        ) : null}
        {filterRefused ? (
          <div className="wh-try wh-error" data-testid="wh-filter-error">
            {describeApiError(log.error)}
          </div>
        ) : null}
      </div>
      <section className="wh-evs" data-testid="wh-requests">
        {!log.data && !filterRefused ? (
          <LoadState
            view={logView.view}
            failed={{ text: log.error ? describeApiError(log.error) : '' }}
            onRetry={logView.retry}
          />
        ) : null}
        {log.data && requests.length === 0 ? (
          <p className="wh-none" data-testid="wh-no-requests">
            {filter ? 'No requests match' : 'No requests yet'}
          </p>
        ) : null}
        {requests.map((r) => (
          <Row
            key={r.id}
            r={r}
            sender={'group' in of}
            open={openId === r.id}
            onToggle={() => setOpenId(openId === r.id ? null : r.id)}
          />
        ))}
        {log.hasNextPage ? (
          <button
            type="button"
            className="btn btn-ghost wh-more"
            data-testid="wh-more"
            disabled={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          >
            Show more
          </button>
        ) : null}
      </section>
    </>
  );
}
