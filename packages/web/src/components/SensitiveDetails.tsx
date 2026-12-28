// The values on a sensitive action's card, in a box that scrolls. A long quote scrolls inside it. One arrow shows at a
// time, beside the text, wherever `cardArrow` says there is more to read.

import { useCallback, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { Detail } from '@patch/wire';
import { cardArrow, type CardArrow, type CardQuote } from '@patch/client';

interface Reading {
  arrow: CardArrow | null;
  /** The box has more below. */
  more: boolean;
  boxScrolls: boolean;
  /** The quotes that scroll, by their place among the details. */
  scrolling: readonly number[];
}

const scrolls = (el: HTMLElement): boolean => el.scrollHeight - el.clientHeight > 1;
const hasMore = (el: HTMLElement): boolean => el.scrollHeight - el.clientHeight - el.scrollTop > 1;
const down = (el: HTMLElement): void =>
  el.scrollBy({ top: el.clientHeight * 0.8, behavior: 'smooth' });
const region = (on: boolean, label: string) =>
  on ? { tabIndex: 0, role: 'region', 'aria-label': label } : {};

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
      className="sensitive-arrow"
      data-up={up || undefined}
      aria-label={label}
      onClick={onClick}
    >
      <Icon size={16} aria-hidden />
    </button>
  );
}

export function SensitiveDetails({ details }: { details: readonly Detail[] }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const quotes = useRef(new Map<number, HTMLDivElement>());
  const [{ arrow, more, boxScrolls, scrolling }, setReading] = useState<Reading>({
    arrow: null,
    more: false,
    boxScrolls: false,
    scrolling: [],
  });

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
    setReading({
      arrow: cardArrow({ top: el.scrollTop, height: el.clientHeight, more: hasMore(el) }, places),
      more: hasMore(el),
      boxScrolls: scrolls(el),
      scrolling: [...quotes.current].filter(([, quote]) => scrolls(quote)).map(([i]) => i),
    });
  }, []);

  useLayoutEffect(() => {
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box.current!);
    seen.observe(box.current!.querySelector('dl')!);
    for (const quote of quotes.current.values()) seen.observe(quote);
    return () => seen.disconnect();
  }, [measure]);

  return (
    <div
      ref={box}
      className="sensitive-details"
      data-testid="sensitive-details"
      data-more={more || undefined}
      data-gutter={boxScrolls || scrolling.length > 0 || undefined}
      onScrollCapture={measure}
      {...region(boxScrolls, 'Details')}
    >
      {arrow?.at === 'up' ? (
        <div className="sensitive-details-top">
          <Arrow
            up
            label={`Scroll up to ${details[arrow.index]!.label.toLowerCase()}`}
            onClick={() => box.current!.scrollTo({ top: arrow.to, behavior: 'smooth' })}
          />
        </div>
      ) : null}
      <dl>
        {details.map((d, i) => (
          <div key={i} data-kind={d.kind}>
            <dt>{d.label}</dt>
            <dd>
              {d.kind === 'quote' ? (
                <>
                  <div
                    ref={(el) => {
                      if (el) quotes.current.set(i, el);
                      else quotes.current.delete(i);
                    }}
                    className="sensitive-quote"
                    data-testid="sensitive-quote"
                    {...region(scrolling.includes(i), d.label)}
                  >
                    {d.value}
                  </div>
                  {arrow?.at === 'quote' && arrow.index === i ? (
                    <Arrow
                      label={`Scroll ${d.label.toLowerCase()}`}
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
        <div className="sensitive-details-bottom">
          <Arrow label="Scroll details" onClick={() => down(box.current!)} />
        </div>
      ) : null}
    </div>
  );
}
