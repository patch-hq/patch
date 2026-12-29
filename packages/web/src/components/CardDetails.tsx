// The values on an approval's card, in a box that scrolls. A long quote scrolls inside it. One arrow shows at a time,
// beside the text, wherever `cardArrow` says there is more to read.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import {
  cardArrow,
  useHeldApproval,
  useShownText,
  type CardArrow,
  type CardQuote,
} from '@patch/client';
import { labelText, type CardDetail } from '@patch/wire';

interface Reading {
  arrow: CardArrow | null;
  /** The box has more below. */
  more: boolean;
  boxScrolls: boolean;
  /** The quotes that scroll, by their place among the details. */
  scrolling: readonly number[];
  /** The end of the box, or of a quote in it, has not been on screen yet. */
  unread: boolean;
}

const scrolls = (el: HTMLElement): boolean => el.scrollHeight - el.clientHeight > 1;
const hasMore = (el: HTMLElement): boolean => el.scrollHeight - el.clientHeight - el.scrollTop > 1;
const atEnd = (el: HTMLElement): boolean => el.checkVisibility?.() !== false && !hasMore(el);
const down = (el: HTMLElement): void =>
  el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' });
const region = (on: boolean, label: string) =>
  on ? { tabIndex: 0, role: 'region', 'aria-label': label } : {};
const QUOTED = new Set<CardDetail['kind']>(['quote', 'command', 'diff']);
const DIFF_LINE: Record<string, string> = { '+': 'add', '-': 'del' };

function Arrow({
  up = false,
  label,
  onClick,
}: {
  up?: boolean;
  label: string;
  onClick: () => void;
}): JSX.Element {
  const Icon = up ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      className="card-arrow"
      data-up={up || undefined}
      aria-label={label}
      onClick={onClick}
    >
      <Icon size={16} aria-hidden />
    </button>
  );
}

function Quoted({
  detail: { kind, value },
  onDrawn,
}: {
  detail: CardDetail;
  onDrawn: () => void;
}): JSX.Element {
  const { text, more, showMore } = useShownText(value, kind === 'diff');
  useEffect(onDrawn, [onDrawn, text]);
  return (
    <>
      {kind === 'diff'
        ? text.split('\n').map((line, i) => (
            <span key={i} data-line={DIFF_LINE[line[0] ?? '']}>
              {line}
              {'\n'}
            </span>
          ))
        : text}
      {more === null ? null : (
        <button type="button" className="card-quote-more" onClick={showMore}>
          {more}
        </button>
      )}
    </>
  );
}

export function CardDetails({ details }: { details: readonly CardDetail[] }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const quotes = useRef(new Map<number, HTMLDivElement>());
  const read = useRef(new Set<HTMLElement>());
  const [{ arrow, more, boxScrolls, scrolling, unread }, setReading] = useState<Reading>({
    arrow: null,
    more: false,
    boxScrolls: false,
    scrolling: [],
    unread: true,
  });
  useHeldApproval(unread);

  const measure = useCallback((): void => {
    const el = box.current!;
    const origin = el.getBoundingClientRect().top - el.scrollTop;
    const places = new Map<number, CardQuote>();
    for (const [i, quote] of quotes.current) {
      const label = quote.closest('[data-kind]')!.firstElementChild!;
      places.set(i, {
        start: label.getBoundingClientRect().top - origin,
        end: quote.getBoundingClientRect().bottom - origin,
        more: hasMore(quote),
      });
    }
    const parts = [el, ...quotes.current.values()];
    for (const part of parts) {
      const drawn = part === el || !part.querySelector('.card-quote-more');
      if (drawn && atEnd(part)) read.current.add(part);
    }
    setReading({
      arrow: cardArrow({ top: el.scrollTop, height: el.clientHeight, more: hasMore(el) }, places),
      more: hasMore(el),
      boxScrolls: scrolls(el),
      scrolling: [...quotes.current].filter(([, quote]) => scrolls(quote)).map(([i]) => i),
      unread: parts.some((part) => !read.current.has(part)),
    });
  }, []);

  useLayoutEffect(() => {
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box.current!);
    seen.observe(box.current!.querySelector('dl')!);
    for (const quote of quotes.current.values()) seen.observe(quote);
    return () => seen.disconnect();
  }, [measure, details.length]);

  return (
    <div
      ref={box}
      className="card-details"
      data-testid="card-details"
      data-more={more || undefined}
      data-gutter={boxScrolls || scrolling.length > 0 || undefined}
      onScrollCapture={measure}
      {...region(boxScrolls, 'Details')}
    >
      {arrow?.at === 'up' ? (
        <div className="card-details-top">
          <Arrow
            up
            label={`Scroll up to ${labelText(details[arrow.index]!).toLowerCase()}`}
            onClick={() => box.current!.scrollTo({ top: arrow.to, behavior: 'smooth' })}
          />
        </div>
      ) : null}
      <dl>
        {details.map((d, i) => (
          <div key={i} data-kind={d.kind} data-quoted={QUOTED.has(d.kind) || undefined}>
            <dt>{d.given ? <code className="md-inline-code">{d.label}</code> : d.label}</dt>
            <dd>
              {QUOTED.has(d.kind) ? (
                <>
                  <div
                    ref={(el) => {
                      if (el) quotes.current.set(i, el);
                      else quotes.current.delete(i);
                    }}
                    className="card-quote"
                    data-testid={d.kind === 'command' ? 'permission-command' : 'card-quote'}
                    {...region(scrolling.includes(i), labelText(d))}
                  >
                    <Quoted detail={d} onDrawn={measure} />
                  </div>
                  {arrow?.at === 'quote' && arrow.index === i ? (
                    <Arrow
                      label={`Scroll ${labelText(d).toLowerCase()}`}
                      onClick={() => down(quotes.current.get(i)!)}
                    />
                  ) : null}
                </>
              ) : (
                d.value
              )}
            </dd>
          </div>
        ))}
      </dl>
      {arrow?.at === 'down' ? (
        <div className="card-details-bottom">
          <Arrow label="Scroll details" onClick={() => down(box.current!)} />
        </div>
      ) : null}
    </div>
  );
}
