import { test, expect, type Page } from '@playwright/test';

// First use of dictation (spec/07 § First use) and background work in the bell
// (spec/09): the mic is there for everyone, an engine that is not ready opens a
// setup window instead of an error, and starting a download moves progress to
// the bell. Runs against the dev harness; the host's report is driven through
// the presence store, as the real host's would arrive.

const CHAT = '/app/dev-harness.html?chat=thread_manager&experimentalFeatures=off';

async function open(page: Page): Promise<void> {
  await page.route('**/api/notifications', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"unread":0}' }),
  );
  await page.goto(CHAT);
  await expect(page.getByTestId('voice-note-btn')).toBeVisible();
}

/** Put the whisper component on the harness host in the given state. */
async function whisper(page: Page, state: string, progress?: number): Promise<void> {
  await page.evaluate(
    ([st, pr]) => {
      const store = (
        window as unknown as {
          __presenceStore: {
            getState(): { hosts: Record<string, { host: { components: unknown[] } }> };
            setState(s: unknown): void;
          };
        }
      ).__presenceStore;
      const hosts = store.getState().hosts;
      const h = hosts['d1']!;
      store.setState({
        hosts: {
          ...hosts,
          d1: {
            ...h,
            host: {
              ...h.host,
              components: [
                {
                  id: 'whisper',
                  label: 'Whisper',
                  bytes: 1_500_000_000,
                  state: st,
                  ...(pr === null ? {} : { progress: pr }),
                },
              ],
            },
          },
        },
      });
    },
    [state, progress ?? null] as const,
  );
}

test.describe('first-use dictation', () => {
  test('the mic is there with experimental features off, and opens the setup window', async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByTestId('call-btn')).toHaveCount(0);
    // A browser cannot run "Parakeet on this computer": dictation is not ready.
    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __preferencesStore: {
            getState(): { preferences: { voiceConfig: { dictation: object } } };
            setState(s: unknown): void;
          };
        }
      ).__preferencesStore;
      const prefs = store.getState().preferences;
      store.setState({
        preferences: {
          ...prefs,
          voiceConfig: {
            ...prefs.voiceConfig,
            dictation: { phone: 'whisper', computer: 'local', tidy: false },
          },
        },
      });
    });
    await page.getByTestId('voice-note-btn').click();
    const win = page.getByRole('dialog', { name: 'Set up dictation' });
    await expect(win).toBeVisible();
    await expect(win).toContainText('Whisper on dev-host');
    await expect(win).toContainText('Deepgram');
    await expect(win).not.toContainText('Parakeet');
    await expect(win).toContainText('ElevenLabs Scribe');
    await expect(win).toContainText('Groq');
    await expect(win).toContainText('Online. Needs a Groq API key.');
    await page.getByTestId('feature-setup-later').click();
    await expect(win).toBeHidden();
  });

  test('a host download shows in the bell and finishes as a notification', async ({ page }) => {
    await open(page);
    await whisper(page, 'downloading', 0.4);
    await page.getByTestId('notif-bell').first().click();
    const row = page.getByTestId('notif-task-component:d1:whisper');
    await expect(row).toContainText('Whisper on dev-host');
    await expect(row).toContainText('600 of 1500 MB');
    await expect(page.getByTestId('notif-spinner').first()).toBeVisible();
    await whisper(page, 'installed');
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId('notif-finished')).toContainText('Dictation is ready');
    await expect(page.getByTestId('notif-spinner')).toHaveCount(0);
  });
});
