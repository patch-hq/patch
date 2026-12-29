import { describe, it, expect } from 'vitest';
import { readAppCss } from '../styles/readAppCss.js';
import { render, screen } from '@testing-library/react';
import { StatusBadge } from '../components/StatusBadge.js';

describe('StatusBadge', () => {
  it('renders working with no ring', () => {
    render(<StatusBadge badge="working" />);
    expect(screen.getByTestId('badge-working')).toBeInTheDocument();
  });
  it('renders permission with orange ring', () => {
    render(<StatusBadge badge="permission" />);
    expect(screen.getByTestId('badge-permission')).toBeInTheDocument();
  });
  it('renders done unread', () => {
    render(<StatusBadge badge="done" />);
    expect(screen.getByTestId('badge-done')).toBeInTheDocument();
  });
  // The read badge is a grey outline circle with nothing inside — no tick.
  it('renders read as an empty outline circle', () => {
    const { container } = render(<StatusBadge badge="read" />);
    const el = screen.getByTestId('badge-read');
    expect(el.textContent).not.toContain('✓');
    expect(container.querySelector('[data-testid="badge-read"] svg circle')).not.toBeNull();
    expect(container.querySelector('[data-testid="badge-read"] svg path')).toBeNull();
    expect(el).toHaveAttribute('aria-label', 'read');
  });

  // spec/14 § Copy: a tooltip is a short name, never a sentence explaining the
  // control. These four were em-dashed explainers ("Working — the agent is
  // mid-turn"); they name the state and stop.
  it.each([
    ['working', 'Working'],
    ['permission', 'Needs your decision'],
    ['done', 'Done'],
    ['read', 'Read'],
    ['background', 'Background job running'],
    ['monitoring', 'Monitoring'],
    ['waiting', 'Waiting'],
  ] as const)('titles the %s badge "%s" — a name, not an explainer', (badge, title) => {
    render(<StatusBadge badge={badge} />);
    const el = screen.getByTestId(`badge-${badge}`);
    expect(el).toHaveAttribute('title', title);
    expect(el.getAttribute('title')).not.toContain('—');
  });
});

// REGRESSION ("new chat thing is massive", Todoist). The variant class must stay
// NAMESPACED. `StatusBadge` used to emit `class="badge permission"`, and
// index.css also has an unrelated `.permission` rule for the transcript's
// approval card (`padding: 12px; margin: 12px 0`) — which landed on the 8px
// sidebar dot and drew a 32px purple blob over the row title.
//
// jsdom applies no stylesheet, so it cannot see the painted size. What it CAN lock is the contract that made
// the collision possible: no bare state name in the class list, and no bare
// state-name selector in the stylesheet that a badge could pick up.
describe('StatusBadge class-name contract', () => {
  const BADGES = [
    'working',
    'permission',
    'done',
    'read',
    'errored',
    'background',
    'monitoring',
    'waiting',
  ] as const;

  it.each(BADGES)('emits `badge badge-%s`, never the bare state name', (badge) => {
    render(<StatusBadge badge={badge} />);
    const el = screen.getByTestId(`badge-${badge}`);
    const classes = [...el.classList];
    expect(classes).toContain('badge');
    expect(classes).toContain(`badge-${badge}`);
    // The whole bug: a bare `permission` class in this list is what let the
    // approval-card rule reach the dot.
    expect(classes).not.toContain(badge);
  });

  it('the stylesheet declares no bare state-name rule a badge could collide with', () => {
    const css = readAppCss();
    // Comments stripped first — the rules above talk ABOUT `.badge.permission`.
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Every `.badge.*` variant selector must carry the `badge-` prefix.
    const variantSelectors = [...rules.matchAll(/\.badge\.([a-z][\w-]*)/g)].map((m) => m[1]!);
    expect(variantSelectors.length).toBeGreaterThan(0);
    for (const sel of variantSelectors) {
      expect(sel.startsWith('badge-')).toBe(true);
    }
    // And the approval-card rule that caused this is still there, still bare —
    // i.e. the fix is the namespacing, not a deletion that would restyle the card.
    expect(/^\.permission \{/m.test(rules)).toBe(true);
  });
});

describe('StatusBadge failed tooltip', () => {
  it('says why the chat failed, in full', () => {
    render(<StatusBadge badge="errored" failureReason="Claude session expired — sign in again" />);
    const badge = screen.getByTestId('badge-errored');
    expect(badge.getAttribute('title')).toBe('Claude session expired — sign in again');
  });

  it('falls back to the state name only when no reason is known', () => {
    render(<StatusBadge badge="errored" />);
    expect(screen.getByTestId('badge-errored').getAttribute('title')).toBe('Failed');
  });
});
