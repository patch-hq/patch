import { useLayoutEffect, useState, type RefObject } from 'react';

/** Marks an element whose natural width the row measures, under the key it is planned by. */
export const MEASURE_KEY = 'data-measure-key';

/** Marks a chip in the row that the plan draws, so it is not counted among the chips that are always there. */
export const PLANNED = 'data-planned';

export interface RowWidths {
  /** Room in the row's content box. */
  available: number;
  gap: number;
  /** Width of every `data-measure-key` element in `measure`, by key. */
  widths: ReadonlyMap<string, number>;
  /** Width of each chip in the row that is always drawn. */
  fixed: readonly number[];
}

/**
 * The widths a row of chips is planned from: its own room, the chips it already holds, and the
 * natural widths of the candidates laid out unseen in `measure`. Measured again when the row
 * resizes or `signature` changes; `null` until the first measure.
 */
export function useRowWidths(
  row: RefObject<HTMLElement | null>,
  measure: RefObject<HTMLElement | null>,
  signature: string,
): RowWidths | null {
  const [measured, setMeasured] = useState<RowWidths | null>(null);
  useLayoutEffect(() => {
    const el = row.current;
    const candidates = measure.current;
    if (!el || !candidates) return;
    const read = (): void => {
      const style = getComputedStyle(el);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      setMeasured({
        available: el.clientWidth - padding,
        gap: parseFloat(style.columnGap) || 0,
        widths: new Map(
          [...candidates.querySelectorAll(`[${MEASURE_KEY}]`)].map((c) => [
            c.getAttribute(MEASURE_KEY)!,
            c.getBoundingClientRect().width,
          ]),
        ),
        fixed: [...el.children]
          .filter((c) => !c.hasAttribute(PLANNED))
          .map((c) => c.getBoundingClientRect().width),
      });
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [row, measure, signature]);
  return measured;
}
