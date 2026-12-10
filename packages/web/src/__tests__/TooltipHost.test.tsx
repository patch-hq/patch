// spec/14 § Copy — Tooltips: the app's own popover, not the browser's slow,
// unstyled built-in one. TooltipHost is the mechanism; the copy itself stays
// exactly what every `title="…"` already says (Sidebar.tooltips.test.tsx,
// tooltipCopy.test.ts, e2e/tooltip-copy.spec.ts pin that half).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { JSX } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { TooltipHost } from '../components/TooltipHost.js';

function Fixture(): JSX.Element {
  return (
    <div>
      <button data-testid="plain-btn" title="Archive">
        icon
      </button>
      <a data-testid="row" title="index-rebuild">
        <button data-testid="nested-btn" title="Pin">
          pin-icon
        </button>
      </a>
    </div>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TooltipHost', () => {
  it('shows nothing until a title-bearing control is hovered', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
  });

  it('draws its own tooltip after a short hover pause, and blanks the native title meanwhile', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);

    // Not yet — the pause hasn't elapsed.
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    expect(btn.getAttribute('title')).toBe('Archive');

    act(() => {
      vi.runAllTimers();
    });

    const bubble = screen.getByTestId('app-tooltip');
    expect(bubble.textContent).toBe('Archive');
    // Only ONE tooltip may show at a time — the native one must be silenced.
    expect(btn.getAttribute('title')).toBeNull();
  });

  it('restores the native title and hides on mouseout', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip')).toBeTruthy();

    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    expect(btn.getAttribute('title')).toBe('Archive');
  });

  it('keeps the restored title once the observer has had its turn', async () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    act(() => {
      vi.runAllTimers();
    });
    await act(async () => {
      fireEvent.mouseOut(btn, { relatedTarget: document.body });
      await Promise.resolve();
    });
    expect(btn.getAttribute('title')).toBe('Archive');
  });

  it('cancels a pending show if the pointer leaves before the pause elapses', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    expect(btn.getAttribute('title')).toBe('Archive');
  });

  it('shows immediately on keyboard focus, for a control reached without a pointer', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.focusIn(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip').textContent).toBe('Archive');

    fireEvent.focusOut(btn, { relatedTarget: document.body });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    expect(btn.getAttribute('title')).toBe('Archive');
  });

  it('shows nothing after a tap: the emulated hover and focus belong to the press', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.pointerDown(btn, { pointerType: 'touch' });
    fireEvent.mouseOver(btn);
    fireEvent.focusIn(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    expect(btn.getAttribute('title')).toBe('Archive');
  });

  it('does not name a button just clicked with the mouse', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.pointerDown(btn, { pointerType: 'mouse' });
    fireEvent.focusIn(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
  });

  it('still names a control on Tab once the press is long past', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    fireEvent.focusIn(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip').textContent).toBe('Archive');
  });

  it('keeps ONE tooltip when the title is rewritten while shown', async () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    act(() => {
      vi.runAllTimers();
    });
    await act(async () => {
      btn.setAttribute('title', 'Archive 2');
      await Promise.resolve();
    });
    expect(btn.getAttribute('title')).toBeNull();
    expect(screen.getAllByTestId('app-tooltip')).toHaveLength(1);
    expect(screen.getByTestId('app-tooltip').textContent).toBe('Archive 2');
    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    expect(btn.getAttribute('title')).toBe('Archive 2');
  });

  it('hides on Escape', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    fireEvent.mouseOver(screen.getByTestId('plain-btn'));
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
  });

  it('hides on scroll, since its position would go stale', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    fireEvent.mouseOver(screen.getByTestId('plain-btn'));
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip')).toBeTruthy();

    fireEvent.scroll(document);
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
  });

  it('moving from a named row straight into one of its own named icons restores the row’s title and shows the icon’s', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const row = screen.getByTestId('row');
    const nested = screen.getByTestId('nested-btn');

    fireEvent.mouseOver(row);
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip').textContent).toBe('index-rebuild');

    // The row's own mouseout does not fire on this transition in a real
    // browser either — entering a child dispatches mouseover on the child
    // without first dispatching mouseout on the parent's own listeners in a
    // way that would restore it, which is exactly the case this component
    // has to cover itself.
    fireEvent.mouseOver(nested);
    expect(row.getAttribute('title')).toBe('index-rebuild');
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.getByTestId('app-tooltip').textContent).toBe('Pin');
    expect(nested.getAttribute('title')).toBeNull();
    // The enclosing row must stay blank while the icon's bubble is up, or the
    // browser draws the row's native tooltip next to ours.
    expect(row.getAttribute('title')).toBeNull();

    fireEvent.mouseOut(nested, { relatedTarget: document.body });
    expect(nested.getAttribute('title')).toBe('Pin');
    expect(row.getAttribute('title')).toBe('index-rebuild');
  });

  it('restores every stashed title on unmount, so a control never loses its name for good', () => {
    const { unmount } = render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    act(() => {
      vi.runAllTimers();
    });
    expect(btn.getAttribute('title')).toBeNull();

    unmount();
    expect(btn.getAttribute('title')).toBe('Archive');
  });
});

describe('TooltipHost — detached trigger', () => {
  it('shows nothing when the hovered node is replaced during the hover pause', () => {
    render(
      <>
        <Fixture />
        <TooltipHost />
      </>,
    );
    const btn = screen.getByTestId('plain-btn');
    fireEvent.mouseOver(btn);
    btn.remove();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
  });

  it('does not cut copy on a control that opts out with data-tooltip-full', () => {
    const long = 'Claude Code returned an error result: You have hit your limit for this account';
    render(
      <>
        <button data-testid="full" title={long} data-tooltip-full="">
          x
        </button>
        <button data-testid="cut" title={long}>
          x
        </button>
        <TooltipHost />
      </>,
    );
    fireEvent.mouseOver(screen.getByTestId('full'));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('app-tooltip').textContent).toBe(long);
    fireEvent.mouseOut(screen.getByTestId('full'));
    fireEvent.mouseOver(screen.getByTestId('cut'));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('app-tooltip').textContent?.endsWith('…')).toBe(true);
  });

  it('draws no bubble when the title only repeats text the element already shows in full', () => {
    render(
      <>
        <span data-testid="detail" title="It has already gone in">
          It has already gone in
        </span>
        <TooltipHost />
      </>,
    );
    const el = screen.getByTestId('detail');
    fireEvent.mouseOver(el);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByTestId('app-tooltip')).toBeNull();
    // The native bubble stays suppressed while hovered, and the title comes back after.
    expect(el.getAttribute('title')).toBeNull();
    fireEvent.mouseOut(el);
    expect(el.getAttribute('title')).toBe('It has already gone in');
  });

  it('still draws the bubble when the repeated text is clipped', () => {
    render(
      <>
        <span data-testid="clip" title="A long line that is cut">
          A long line that is cut
        </span>
        <TooltipHost />
      </>,
    );
    const el = screen.getByTestId('clip');
    Object.defineProperty(el, 'scrollWidth', { value: 200 });
    Object.defineProperty(el, 'clientWidth', { value: 100 });
    fireEvent.mouseOver(el);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('app-tooltip')).toBeTruthy();
  });
});
