import { test, expect } from '@playwright/test';

// spec/14 § Viewing files — `view_file` shows a file to the USER, so its row IS
// the file: a sandboxed frame with the filename and an expand control above it,
// not a disclosure that has to be opened first. The inverse of `Read`, which
// pulls bytes into the agent's context.
const VIEW_FILE_CHAT = '/app/dev-harness.html?chat=chat_view_file';
const VIEW_FILE_IMAGE_CHAT = '/app/dev-harness.html?chat=chat_view_file_image';
const VIEW_FILE_DOCX_CHAT = '/app/dev-harness.html?chat=chat_view_file_docx';
const VIEW_FILE_PDF_CHAT = '/app/dev-harness.html?chat=chat_view_file_pdf';

// A 1x1 red PNG, served for the artifact URL so the <img> really decodes.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('view_file', () => {
  test('renders the file inline in a sandboxed frame, no disclosure to open', async ({ page }) => {
    await page.goto(VIEW_FILE_CHAT);

    const card = page.getByTestId('view-file');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-kind', 'html');
    // It replaces the ordinary tool row entirely — nothing to expand first.
    await expect(page.getByTestId('tool-call')).toHaveCount(0);
    await expect(page.getByTestId('tool-result')).toHaveCount(0);

    // The frame points at the published page and is sandboxed WITHOUT
    // allow-same-origin, so agent-named content cannot reach the SPA's
    // stored credential.
    const frame = page.getByTestId('view-file-frame');
    await expect(frame).toHaveAttribute(
      'src',
      '/api/chats/chat_view_file/artifact/deadbeef?link=harness-write',
    );
    await expect(frame).toHaveAttribute(
      'sandbox',
      'allow-scripts allow-popups allow-popups-to-escape-sandbox',
    );

    // The filename labels it, and there is a direct open-in-new-tab route.
    await expect(page.getByTestId('view-file-expand')).toContainText('plants.html');
    await expect(page.getByTestId('view-file-open')).toHaveAttribute(
      'href',
      '/api/chats/chat_view_file/artifact/deadbeef?link=harness-write',
    );
  });

  test('expands to a taller frame', async ({ page }) => {
    await page.goto(VIEW_FILE_CHAT);
    const card = page.getByTestId('view-file');
    await expect(card).toHaveAttribute('data-expanded', 'false');
    const before = (await page.getByTestId('view-file-frame').boundingBox())!.height;

    await page.getByTestId('view-file-expand').click();
    await expect(card).toHaveAttribute('data-expanded', 'true');
    const after = (await page.getByTestId('view-file-frame').boundingBox())!.height;
    expect(after).toBeGreaterThan(before);
  });

  test('an image result renders as a picture and opens the full-screen lightbox', async ({
    page,
  }) => {
    await page.route('**/api/chats/*/artifact/*', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
    );
    await page.goto(VIEW_FILE_IMAGE_CHAT);

    const card = page.getByTestId('view-file');
    await expect(card).toHaveAttribute('data-kind', 'image');
    // No sandboxed frame and no height-expand control for an image — the
    // lightbox is how it gets seen full-size.
    await expect(page.getByTestId('view-file-frame')).toHaveCount(0);
    await expect(page.getByTestId('view-file-expand')).toHaveCount(0);

    const picture = page.getByTestId('view-file-image');
    await expect(picture.locator('img')).toHaveAttribute(
      'src',
      '/api/chats/chat_view_file_image/artifact/beef01?link=harness&w=960',
    );

    await picture.click();
    const lightbox = page.getByTestId('image-lightbox');
    await expect(lightbox).toBeVisible();
    await expect(lightbox.locator('img')).toHaveAttribute(
      'src',
      '/api/chats/chat_view_file_image/artifact/beef01?link=harness',
    );

    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);
  });

  test('a PDF result is a card that opens it in a tab of its own, never a frame', async ({
    page,
  }) => {
    await page.goto(VIEW_FILE_PDF_CHAT);

    const card = page.getByTestId('view-file');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-kind', 'pdf');
    await expect(card).toContainText('invoice.pdf');
    await expect(page.getByTestId('tool-call')).toHaveCount(0);
    await expect(page.getByTestId('tool-result')).toHaveCount(0);
    await expect(card.locator('iframe')).toHaveCount(0);
    await expect(page.getByTestId('view-file-open')).toHaveAttribute(
      'href',
      '/api/chats/chat_view_file_pdf/artifact/pdf001?link=harness',
    );
  });

  test('a Word document renders as a download card with name, size and a download link', async ({
    page,
  }) => {
    await page.goto(VIEW_FILE_DOCX_CHAT);

    const card = page.getByTestId('view-file');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-kind', 'file');
    await expect(page.getByTestId('tool-call')).toHaveCount(0);
    await expect(page.getByTestId('view-file-frame')).toHaveCount(0);
    await expect(page.getByTestId('view-file-filename')).toHaveText('Report Q3.docx');
    await expect(page.getByTestId('view-file-size')).toContainText('47');

    const link = page.getByTestId('view-file-download');
    await expect(link).toHaveAttribute(
      'href',
      '/api/chats/chat_view_file_docx/artifact/doc001?link=harness',
    );
    await expect(link).toHaveAttribute('download', 'Report Q3.docx');
  });
});
