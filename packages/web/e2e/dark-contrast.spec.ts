import { test, expect, type Page } from '@playwright/test';

// Dark mode paints from the real cascade, which jsdom does not apply, so each
// surface that once went unreadable in dark is measured once here in a real
// browser, against whatever is painted behind it: blockquotes, fenced code, the
// approval and question cards, and transcript tables.

type Rgba = [number, number, number, number];

function parse(value: string): Rgba {
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/.exec(value);
  if (!m) throw new Error(`unparseable colour: "${value}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio. */
function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const AA = 4.5;

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
});

const QUOTE = [
  'Intro line.',
  '',
  '> Quoted prompt text with `inline code` and **bold**.',
  '>',
  '> ```js',
  '> const a = 1;',
  '> ```',
  '>',
  '> - item one',
  '> - item two',
  '',
  'Outro.',
].join('\n');

test('blockquote content is readable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  await page.evaluate((content) => {
    (
      window as unknown as { __store: { getState: () => { applyEvent: (e: unknown) => void } } }
    ).__store
      .getState()
      .applyEvent({
        type: 'chat.message',
        chatId: 'chat_bus',
        role: 'assistant',
        content,
        seq: 9200,
      });
  }, QUOTE);
  const bq = page.locator('.md blockquote').last();
  await expect(bq).toBeVisible();
  const rows = await bq.evaluate((root) => {
    const out: { tag: string; color: string; bg: string }[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      const cs = getComputedStyle(el);
      // Nearest non-transparent background up the tree.
      let bg = 'rgba(0, 0, 0, 0)';
      for (let n: Element | null = el; n; n = n.parentElement) {
        const b = getComputedStyle(n).backgroundColor;
        if (!/, 0\)$/.test(b) && b !== 'transparent') {
          bg = b;
          break;
        }
      }
      out.push({ tag: el.tagName + '.' + el.className, color: cs.color, bg });
    }
    return out;
  });
  for (const r of rows) {
    expect
      .soft(contrast(parse(r.color), parse(r.bg)), `${r.tag} ${r.color} on ${r.bg}`)
      .toBeGreaterThan(AA);
  }
});

test('every hljs token clears AA against the code-block surface', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_bus');
  const pre = page.locator('.md-pre').first();
  await expect(pre).toBeVisible();
  const surface = parse(await pre.evaluate((el) => getComputedStyle(el).backgroundColor));

  // The base `.hljs` colour (what a token with no specific class, like
  // `.hljs-property` on `pods.length`, falls back to) and every classed token
  // actually present in the fixture's rendered HTML.
  const code = pre.locator('code.hljs');
  const baseColour = parse(await code.evaluate((el) => getComputedStyle(el).color));
  expect(
    contrast(baseColour, surface),
    `.hljs base colour on the code surface`,
  ).toBeGreaterThanOrEqual(AA);

  const tokenClasses = ['hljs-keyword', 'hljs-title', 'hljs-string'];
  for (const cls of tokenClasses) {
    const el = pre.locator(`.${cls}`).first();
    await expect(el, `.${cls} present in the fixture`).toHaveCount(1);
    const colour = parse(await el.evaluate((n) => getComputedStyle(n).color));
    expect(contrast(colour, surface), `.${cls} on the code surface`).toBeGreaterThanOrEqual(AA);
  }
});

// The unreadable-question card carries the same testid and no `data-resolved`
// either, so "pending" has to exclude it explicitly.
const PENDING_QUESTION =
  '[data-testid="question-card"]:not([data-resolved]):not(.question-card-broken)';
const ANSWERED_QUESTION = '[data-testid="question-card"][data-resolved]';
const BROKEN_QUESTION = '.question-card-broken';
const PENDING_APPROVAL = '[data-testid="permission"]:not([data-resolved])';

/**
 * A palette token, normalised into the same `rgb(r, g, b)` form
 * `getComputedStyle` reports a painted colour in — by asking the browser to
 * resolve it as a real colour rather than string-matching a hex.
 */
async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${n})`;
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  }, name);
}

async function bg(page: Page, sel: string): Promise<string> {
  return page
    .locator(sel)
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function borderOf(page: Page, sel: string): Promise<{ color: string; width: string }> {
  return page
    .locator(sel)
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return { color: s.borderTopColor, width: s.borderTopWidth };
    });
}

/** The assertions that must hold identically in light and in dark. */
async function assertOutlinedNotFilled(page: Page): Promise<void> {
  const waitingTint = await token(page, '--waiting-tint');
  const waiting = await token(page, '--waiting');

  // 1. The approval card still IS the amber fill. This is the guard on the
  //    fix's scope: `.permission` is shared, and washing the orange out of it
  //    would have taken the approval card's deliberate colour with it.
  await expect(page.locator(PENDING_APPROVAL).first()).toBeVisible();
  // The approval card keeps the waiting hue as its border.
  expect((await borderOf(page, PENDING_APPROVAL)).color).toBe(waiting);

  // 2. The question card is NOT.
  await expect(page.locator(PENDING_QUESTION).first()).toBeVisible();
  const cardBg = await bg(page, PENDING_QUESTION);
  expect(cardBg).not.toBe(waitingTint);

  // 3. It is defined by an outline instead — a real border, in the waiting
  //    hue, so the amber survives as structure rather than as a slab.
  const cardBorder = await borderOf(page, PENDING_QUESTION);
  expect(cardBorder.width).not.toBe('0px');
  expect(cardBorder.color).toBe(waiting);

  // 4. The amber has not simply been deleted — it survives as the accent
  //    detail the outline leaves room for, on the chip that labels the
  //    question. Losing it entirely would make a question indistinguishable
  //    from any other quiet panel in the transcript.
  const chip = page.locator('.question-header').first();
  expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(waitingTint);
  expect(await chip.evaluate((el) => getComputedStyle(el).color)).toBe(waiting);

  // 5. The option rows still read as their own controls against it. With the
  //    card no longer orange, rows painted the same surface as the card would
  //    dissolve into it — the exact way this fix could go wrong.
  const optionBg = await bg(page, '.question-option');
  expect(optionBg).not.toBe(cardBg);
  const optionBorder = await borderOf(page, '.question-option');
  expect(optionBorder.width).not.toBe('0px');

  // 6. ...and a picked row is unmistakable: the accent ring, not a tint that
  //    happens to differ by a shade.
  const accent = await token(page, '--accent');
  await page.locator('.question-option').first().click();
  const picked = page.locator('.question-option.selected').first();
  await expect(picked).toBeVisible();
  const pickedBorder = await borderOf(page, '.question-option.selected');
  expect(pickedBorder.color).toBe(accent);
  expect(await picked.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');

  // 7. An answered card is still visibly answered. `.permission.resolved`
  //    signalled that by swapping the amber fill for the panel — with the
  //    pending card already on the panel, that alone would have made the two
  //    identical.
  const answeredBorder = await borderOf(page, ANSWERED_QUESTION);
  expect(answeredBorder.color).not.toBe(cardBorder.color);
  const answeredOpacity = await page
    .locator(ANSWERED_QUESTION)
    .first()
    .evaluate((el) => getComputedStyle(el).opacity);
  expect(Number(answeredOpacity)).toBeLessThan(1);

  // 8. A question the app could not read is not waiting on you: neutral border
  //    (not the pending amber), with its message in the danger colour.
  const danger = await token(page, '--danger');
  await expect(page.locator(BROKEN_QUESTION)).toBeVisible();
  expect((await borderOf(page, BROKEN_QUESTION)).color).toBe(answeredBorder.color);
  expect(
    await page
      .locator(`${BROKEN_QUESTION} [role="alert"]`)
      .evaluate((el) => getComputedStyle(el).color),
  ).toBe(danger);
  expect(await bg(page, BROKEN_QUESTION)).not.toBe(waitingTint);
}

const CARD = '[data-testid="permission"]:not([data-resolved])';

async function assertApprovalCard(page: Page): Promise<void> {
  const card = page.locator(CARD).first();
  await expect(card).toBeVisible();
  const waitingTint = await token(page, '--waiting-tint');
  const waiting = await token(page, '--waiting');
  const voice = await token(page, '--voice');
  const accent = await token(page, '--accent');

  const s = await card.evaluate((el) => {
    const c = getComputedStyle(el);
    return { bg: c.backgroundColor, border: c.borderTopColor, width: c.borderTopWidth };
  });
  expect(s.bg).not.toBe(waitingTint);
  expect(s.width).not.toBe('0px');
  expect(s.border).toBe(waiting);

  const btn = (name: string) =>
    card
      .locator('.permission-buttons button')
      .filter({ hasText: name })
      .first()
      .evaluate((el) => {
        const c = getComputedStyle(el);
        return { bg: c.backgroundColor, border: c.borderTopWidth };
      });
  const approve = await btn('Approve');
  const deny = await btn('Deny');
  expect(approve.bg).toBe(accent);
  expect(deny.bg).not.toBe(voice);
  expect(deny.bg).not.toBe(accent);
  expect(deny.border).not.toBe('0px');
}

const QUESTION_CARDS = '/app/dev-harness.html?chat=chat_question_styles';

test('the approval card is an outlined panel with one filled button', async ({ page }) => {
  await page.goto(QUESTION_CARDS);
  await assertApprovalCard(page);
});

test('the question card is outlined, not filled with the waiting amber, and its Other box is not a white slab', async ({
  page,
}) => {
  await page.goto(QUESTION_CARDS);
  await assertOutlinedNotFilled(page);
  await page.getByTestId('question-other').first().click();
  const box = page.getByTestId('question-other-input');
  await expect(box).toBeVisible();
  const boxBg = await box.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(boxBg).not.toBe('rgb(255, 255, 255)');
  // And it belongs to the same surface family as the option rows it sits with.
  expect(boxBg).toBe(await bg(page, '.question-option:not(.selected)'));
});

const TABLE_SEL = '.msg-assistant .content table >> nth=0';

interface Painted {
  ground: Rgba;
  border: Rgba;
  headFill: Rgba;
  headInk: Rgba;
  oddFill: Rgba;
  evenFill: Rgba;
  bodyInk: Rgba;
}

/** Every colour the table paints, plus the opaque colour behind the table. */
async function paintedColours(page: Page): Promise<Painted> {
  return page.locator(TABLE_SEL).evaluate((el) => {
    const parse = (c: string): [number, number, number, number] => {
      const m = /rgba?\(([^)]+)\)/.exec(c);
      if (!m) throw new Error(`unparsed colour ${c}`);
      const p = m[1]!
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [p[0]!, p[1]!, p[2]!, p[3] ?? 1];
    };
    // The first opaque background at or above `from` — what the eye sees
    // behind a transparent element. Translucent layers are composited on the
    // way down.
    const groundOf = (from: Element): [number, number, number, number] => {
      const layers: Array<[number, number, number, number]> = [];
      for (let n: Element | null = from; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] === 1) break;
      }
      let out: [number, number, number, number] = [255, 255, 255, 1];
      for (const l of layers.reverse()) {
        out = [
          l[0] * l[3] + out[0] * (1 - l[3]),
          l[1] * l[3] + out[1] * (1 - l[3]),
          l[2] * l[3] + out[2] * (1 - l[3]),
          1,
        ];
      }
      return out;
    };
    const th = el.querySelector('th') as HTMLElement;
    const rows = el.querySelectorAll('tbody tr');
    const odd = rows[0]!.querySelector('td') as HTMLElement;
    const even = rows[1]!.querySelector('td') as HTMLElement;
    return {
      ground: groundOf(el.parentElement as Element),
      border: parse(getComputedStyle(th).borderBottomColor),
      headFill: groundOf(th),
      headInk: parse(getComputedStyle(th).color),
      oddFill: groundOf(odd),
      evenFill: groundOf(even),
      bodyInk: parse(getComputedStyle(odd).color),
    };
  });
}

test('a transcript table keeps its grid, header, stripes and text legible', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_table');
  await expect(page.locator(TABLE_SEL)).toBeVisible();
  const c = await paintedColours(page);
  expect(c.border[3]).toBe(1);
  expect(contrast(c.border, c.ground)).toBeGreaterThanOrEqual(3);
  expect(contrast(c.border, c.oddFill)).toBeGreaterThanOrEqual(3);
  expect(contrast(c.border, c.evenFill)).toBeGreaterThanOrEqual(3);
  expect(contrast(c.headFill, c.ground)).toBeGreaterThanOrEqual(1.25);
  expect(contrast(c.headFill, c.oddFill)).toBeGreaterThanOrEqual(1.25);
  expect(contrast(c.headFill, c.evenFill)).toBeGreaterThanOrEqual(1.1);
  expect(contrast(c.oddFill, c.evenFill)).toBeGreaterThanOrEqual(1.1);
  expect(contrast(c.headInk, c.headFill)).toBeGreaterThanOrEqual(7);
  expect(contrast(c.bodyInk, c.oddFill)).toBeGreaterThanOrEqual(7);
  expect(contrast(c.bodyInk, c.evenFill)).toBeGreaterThanOrEqual(7);
});
