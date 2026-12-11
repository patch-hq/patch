// DESKTOP-REVIEW style assertions — the visual/CSS items (A5, B2, B3) can't be
// exercised behaviourally in jsdom (no stylesheet cascade), so they're locked
// against the source of `index.css` instead. Verify the rendered look on prod.

import { describe, it, expect } from 'vitest';
import { readAppCssResolved } from '../styles/readAppCss.js';

// Vitest runs from the @patch/web package root, so index.css is at src/index.css.
const css = readAppCssResolved();

/** Extract every declaration block whose selector list mentions `needle`. */
function blocksMentioning(needle: string): string[] {
  const blocks: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const selector = (m[1] ?? '').trim();
    if (selector.split(',').some((s) => s.trim().split(/\s+/).includes(needle))) {
      blocks.push(m[2] ?? '');
    }
  }
  return blocks;
}

describe('DESKTOP-REVIEW styles', () => {
  // B2: prose must stay in one font — inline code must NOT pull the mono family
  // into body text. Only fenced code blocks (`.md-pre code`) use mono.
  it('B2: .md-inline-code does not switch to the mono font', () => {
    const blocks = blocksMentioning('.md-inline-code');
    expect(blocks.length).toBeGreaterThan(0);
    for (const body of blocks) {
      expect(body).not.toMatch(/JetBrains Mono/);
    }
  });

  // The UA stylesheet gives <code> a monospace family, so "does not name mono"
  // is not enough: the rule must actively inherit the prose face.
  it('B2: .md-inline-code inherits the prose font family', () => {
    const blocks = blocksMentioning('.md-inline-code').filter((b) => b.includes('font-size'));
    expect(blocks.length).toBeGreaterThan(0);
    for (const body of blocks) {
      expect(body).toMatch(/font-family:\s*inherit/);
    }
  });

  // Tool rows are furniture in the same transcript as the prose: same face AND
  // same size as the body, not a hard-coded px that drifts from it.
  it('B3: tool rows use the body font size', () => {
    const blocks = blocksMentioning('.tool-call').filter((b) => b.includes('Figtree Variable'));
    expect(blocks.length).toBeGreaterThan(0);
    for (const body of blocks) {
      expect(body).toMatch(/font-size:\s*inherit/);
    }
  });

  it('B2: fenced code blocks (.md-pre code) still use the mono font', () => {
    const preBlocks = blocksMentioning('code').filter((b) => b.includes('JetBrains Mono'));
    // At least one `code` rule (the fenced-block rule) keeps mono.
    expect(preBlocks.length).toBeGreaterThan(0);
  });

  // B3: the transcript body font is the warmer, bundled Figtree — not Inter.
  it('B3: body uses the bundled Figtree Variable font', () => {
    const bodyBlocks = blocksMentioning('body');
    const withFont = bodyBlocks.filter((b) => b.includes('font-family'));
    expect(withFont.length).toBeGreaterThan(0);
    expect(withFont.some((b) => b.includes('Figtree Variable'))).toBe(true);
    // The font is self-hosted (CSP blocks external fonts) — imported by package.
    expect(css).toContain('@fontsource-variable/figtree');
  });

  // The chat header is a 3-zone grid — folder (left) · title (centre) · actions
  // (right) — with the title centred natively (no kebab, no absolute positioning).
  //
  // It is a FLEX row, not a grid. Grid could not express it: with `1fr auto 1fr`
  // the `auto` centre track sizes to the title's max-content and claims free
  // space before the `fr` tracks, so a long chat name overflowed its column and
  // printed over the folder crumb once the editor rail narrowed the panel (the user,
  // `patch/todo.md` — "folder crumb and chat title crash into each other when
  // the editor is open"). `minmax(0, auto)` does not help — the zero only sets
  // the base size, the growth limit is still max-content. Flex shrinking is what
  // actually yields, so the construction is asserted, not incidental.
  it('the chat header is a flex row (grid could not make the title yield)', () => {
    const joined = blocksMentioning('.chat-head').join('\n');
    expect(/display:\s*flex/.test(joined)).toBe(true);
    expect(/grid-template-columns/.test(joined)).toBe(false);
  });

  // The title is the only zone that gives up space without a floor.
  it('the title shrinks and truncates; the crumb and actions have floors', () => {
    const title = blocksMentioning('.chat-head-title').join('\n');
    expect(/flex:\s*0 1 auto/.test(title)).toBe(true);
    expect(/min-width:\s*0/.test(title)).toBe(true);

    const chatTitle = blocksMentioning('.chat-title').join('\n');
    expect(/text-overflow:\s*ellipsis/.test(chatTitle)).toBe(true);
    expect(/white-space:\s*nowrap/.test(chatTitle)).toBe(true);

    // The left zone holds only Back / Forward now (the folder/host crumb moved
    // under the title), so it carries NO explicit floor of its own — the nav
    // controls' own `flex-shrink: 0` is what stops them collapsing, and an
    // extra floor on the zone would claim width `.chat-head-actions` needs for
    // its own equal `1 1 0` share at narrow viewports (it did, once — the zone
    // squeezed the actions zone to literally zero). The action icons must never
    // be squeezed below their real tap size either; they collapse into the
    // hamburger instead (see index.css's `@container` rule on `.chat-head-actions`).
    expect(/min-width/.test(blocksMentioning('.chat-head-left').join('\n'))).toBe(false);
    expect(/flex-shrink:\s*0/.test(blocksMentioning('.nav-history').join('\n'))).toBe(true);
    expect(/flex-shrink:\s*0/.test(blocksMentioning('.head-action').join('\n'))).toBe(true);
  });

  // A narrow file-editor tab must wrap the meta strip's controls under the path
  // instead of clipping them off the right edge.
  it('file editor meta strip wraps in a narrow editor column', () => {
    expect(css).toMatch(/\.browse-editor\s*\{[^}]*container-type:\s*inline-size/);
    const m = css.match(/@container \(max-width: \d+px\)\s*\{\s*\.browse-meta\s*\{([^}]*)\}/);
    expect(m).not.toBeNull();
    expect(m?.[1]).toMatch(/flex-wrap:\s*wrap/);
  });
});
