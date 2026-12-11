import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

// Real-browser e2e for the account's Claude Code settings.json (Settings →
// Advanced → Provider settings): one text every host lays over its own file,
// edited in place and saved to the server (spec/02 § Provider settings).
const EDITOR = 'claude-settings';

async function openEditor(page: Page, json: string) {
  const server = await stubSettingsApi(page, { preferences: { claudeSettingsJson: json } });
  await page.goto(settingsUrl('provider-settings'));
  await page.getByTestId(`${EDITOR}-edit`).click();
  await expect(page.getByTestId(`${EDITOR}-json`)).toBeVisible();
  return server;
}

test.describe('Settings → Provider settings → Claude Code settings', () => {
  test('the row reads Customised for a text, and the Agent page does not carry it', async ({
    page,
  }) => {
    await stubSettingsApi(page, { preferences: { claudeSettingsJson: '{"model":"opus"}' } });
    await page.goto(settingsUrl('provider-settings'));
    await expect(page.getByTestId(EDITOR)).toContainText('Customised');
    await page.goto(settingsUrl('agent'));
    await expect(page.getByTestId(EDITOR)).toHaveCount(0);
  });

  test('opens holding the account’s text, saves it to the server, and closes', async ({ page }) => {
    const server = await openEditor(page, '{"model":"opus"}');
    await expect(page.getByTestId(`${EDITOR}-json`)).toHaveValue('{"model":"opus"}');
    await page.getByTestId(`${EDITOR}-json`).fill('{"model":"sonnet"}');
    await page.getByTestId(`${EDITOR}-save`).click();
    await expect(page.getByTestId(`${EDITOR}-json`)).toHaveCount(0);
    expect(server.patches).toEqual([{ claudeSettingsJson: '{"model":"sonnet"}' }]);
  });

  test('text that is not a JSON object is refused in the server’s words and stays open', async ({
    page,
  }) => {
    await stubSettingsApi(page);
    await page.route('**/api/settings', (r) =>
      r.request().method() === 'PATCH'
        ? r.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'settings.json must be a JSON object' }),
          })
        : r.fallback(),
    );
    await page.goto(settingsUrl('provider-settings'));
    await page.getByTestId(`${EDITOR}-edit`).click();
    await page.getByTestId(`${EDITOR}-json`).fill('[1]');
    await page.getByTestId(`${EDITOR}-save`).click();
    await expect(page.getByTestId(`${EDITOR}-json`)).toBeVisible();
    await expect(page.getByText('must be a JSON object')).toBeVisible();
  });

  // The reported bug is specifically the EMPTY file: `.claude-settings-json`
  // had no CSS rule at all, so with no content the textarea collapsed to zero
  // height with no border and the subsection read as a heading plus an orphan
  // Save button. Measured in a real browser — jsdom has no cascade, so only
  // this can catch it.
  test.describe('with an empty settings.json', () => {
    test.beforeEach(async ({ page }) => {
      await openEditor(page, '');
    });

    test('the editor is still a visible box several lines tall', async ({ page }) => {
      const box = await page.getByTestId('claude-settings-json').evaluate((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          value: (el as HTMLTextAreaElement).value,
          height: r.height,
          width: r.width,
          lineHeight: parseFloat(cs.lineHeight),
          fontFamily: cs.fontFamily,
          borderTopWidth: parseFloat(cs.borderTopWidth),
          borderBottomWidth: parseFloat(cs.borderBottomWidth),
          borderStyle: cs.borderTopStyle,
          borderColor: cs.borderTopColor,
          paddingLeft: parseFloat(cs.paddingLeft),
          paddingTop: parseFloat(cs.paddingTop),
          resize: cs.resize,
        };
      });
      // The exact reported case: nothing in it.
      expect(box.value).toBe('');
      // …and it is nonetheless a real, aimable box.
      expect(box.height).toBeGreaterThanOrEqual(96);
      expect(box.width).toBeGreaterThanOrEqual(200);
      // Several rows of JSON fit without scrolling.
      expect(box.height).toBeGreaterThanOrEqual(box.lineHeight * 5);
      // With a drawn border on every side…
      expect(box.borderTopWidth).toBeGreaterThanOrEqual(1);
      expect(box.borderBottomWidth).toBeGreaterThanOrEqual(1);
      expect(box.borderStyle).toBe('solid');
      expect(box.borderColor).not.toBe('rgba(0, 0, 0, 0)');
      // …text inset from it, monospace for JSON, and draggable taller.
      expect(box.paddingLeft).toBeGreaterThanOrEqual(4);
      expect(box.paddingTop).toBeGreaterThanOrEqual(4);
      expect(box.fontFamily).toContain('JetBrains Mono');
      expect(box.resize).toBe('vertical');
    });

    test('the empty editor names what it holds with a placeholder', async ({ page }) => {
      const json = page.getByTestId('claude-settings-json');
      await expect(json).toHaveValue('');
      await expect(json).toHaveAttribute('placeholder', '{}');
    });

    test('Save sits directly under the editor rather than floating orphaned', async ({ page }) => {
      const geom = await page.evaluate(() => {
        const wrap = document.querySelector('[data-testid="claude-settings-row"]');
        const ta = document.querySelector('[data-testid="claude-settings-json"]');
        const save = document.querySelector('[data-testid="claude-settings-save"]');
        if (!wrap || !ta || !save) throw new Error('Claude Code settings subsection not rendered');
        const w = wrap.getBoundingClientRect();
        const t = ta.getBoundingClientRect();
        const s = save.getBoundingClientRect();
        return {
          taBottom: t.bottom,
          taLeft: t.left,
          taRight: t.right,
          saveTop: s.top,
          saveLeft: s.left,
          saveRight: s.right,
          wrapWidth: w.width,
        };
      });
      // Below the box it saves, not beside or above it.
      expect(geom.saveTop).toBeGreaterThanOrEqual(geom.taBottom);
      // …tucked against it, not adrift down the page.
      expect(geom.saveTop - geom.taBottom).toBeLessThanOrEqual(16);
      // …and aligned to the editor's right edge (the design's action row), so
      // the pair reads as one group.
      expect(Math.abs(geom.saveRight - geom.taRight)).toBeLessThanOrEqual(1);
      // The button hugs its label instead of stretching the group's width.
      expect(geom.saveLeft).toBeGreaterThan(geom.taLeft + (geom.taRight - geom.taLeft) / 2);
    });

    test('the editor is readable in the dark colour scheme too', async ({ page }) => {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        const seen = await page.getByTestId('claude-settings-json').evaluate((el) => {
          const cs = getComputedStyle(el);
          const parse = (c: string): [number, number, number] => {
            const n = c.match(/[\d.]+/g)?.map(Number) ?? [];
            return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0];
          };
          const lum = (c: string): number => {
            const [r, g, b] = parse(c).map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          return {
            textVsFill:
              (Math.max(lum(cs.color), lum(cs.backgroundColor)) + 0.05) /
              (Math.min(lum(cs.color), lum(cs.backgroundColor)) + 0.05),
            borderVsFill:
              (Math.max(lum(cs.borderTopColor), lum(cs.backgroundColor)) + 0.05) /
              (Math.min(lum(cs.borderTopColor), lum(cs.backgroundColor)) + 0.05),
            height: el.getBoundingClientRect().height,
          };
        });
        // Typed JSON clears AA against the fill…
        expect(seen.textVsFill, `${scheme}: text on fill`).toBeGreaterThanOrEqual(4.5);
        // …and the box's own edge is distinguishable from it.
        expect(seen.borderVsFill, `${scheme}: border on fill`).toBeGreaterThan(1.1);
        expect(seen.height, `${scheme}: height`).toBeGreaterThanOrEqual(96);
      }
    });
  });
});
