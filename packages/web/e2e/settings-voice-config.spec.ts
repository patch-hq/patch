import { test, expect, type Page } from '@playwright/test';
import { settingsUrl, stubSettingsApi } from './settingsHarness.js';

/** The pill currently chosen in a Pills group. */
async function chosen(page: Page, testid: string): Promise<string> {
  // The label only: a Live mark inside the pill is not part of its name.
  return page
    .getByTestId(testid)
    .locator('button[aria-pressed="true"]')
    .evaluate((b) =>
      [...b.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
        .trim(),
    );
}

/** Wait for a Pills group to settle on `label` — a click re-renders the group, so
 *  reading the chosen pill straight after one can see the old choice. */
async function expectChosen(page: Page, testid: string, label: string): Promise<void> {
  await expect.poll(() => chosen(page, testid)).toBe(label);
}

/** Merge `extra` into host d1's report, as a host's next `host.host` would. */
async function reportHost(page: Page, extra: Record<string, unknown>): Promise<void> {
  await page.evaluate((patch) => {
    const store = (
      window as unknown as {
        __presenceStore: {
          getState(): {
            hosts: Record<string, { host: Record<string, unknown> | null }>;
            setHostReport(r: Record<string, unknown>): void;
          };
        };
      }
    ).__presenceStore;
    const host = store.getState().hosts['d1']!.host!;
    store.getState().setHostReport({ ...host, type: 'host.host', ...patch });
  }, extra);
}

/** What a host read from each provider (spec/07 § The voice agent). */
const CATALOG = {
  voiceCatalog: {
    gemini: {
      at: 1,
      models: [
        {
          id: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
          label: 'Gemini 2.5 Flash Native Audio',
        },
      ],
      voices: [
        { id: 'Puck', label: 'Puck' },
        { id: 'Kore', label: 'Kore' },
      ],
    },
    openai: {
      at: 1,
      models: [{ id: 'gpt-realtime-2.1-mini', label: 'gpt-realtime-2.1-mini' }],
      voices: [{ id: 'marin', label: 'marin' }],
    },
    elevenlabs: {
      at: 1,
      models: [{ id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' }],
      voices: [{ id: 'v-rachel', label: 'Rachel' }],
      speechModels: [{ id: 'eleven_v3_conversational', label: 'Eleven v3 conversational' }],
    },
  },
};

// Real-browser e2e for Settings → Voice calls (spec/14 § Voice): the call, with
// the voice agent revealed one choice at a time — provider, model, voice, then
// only that provider's sound controls — and the rest folded into rows that open.
test.describe('Settings — Voice calls', () => {
  test.beforeEach(async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('voice'));
    await expect(page.getByTestId('settings-calls')).toBeVisible();
  });

  test('four providers, Local first; the model, then the voice and how it sounds', async ({
    page,
  }) => {
    await expect(page.getByTestId('voice-agent-provider').locator('button')).toHaveText([
      'Local',
      'Gemini',
      'OpenAI',
      'ElevenLabs',
    ]);
    await expectChosen(page, 'voice-agent-provider', 'Gemini');
    await reportHost(page, CATALOG);
    await expect(page.getByTestId('voice-agent-model').locator('option')).toHaveText([
      'Gemini 2.5 Flash Native Audio',
    ]);
    // The voice in use is the provider's own until one is chosen, so how it sounds
    // is offered as soon as there is a model.
    await expect(page.getByTestId('voice-agent-sound')).toBeVisible();
    await page.getByTestId('voice-agent-voice').selectOption('Kore');
    await expect(page.getByTestId('voice-agent-sound')).toBeVisible();
    // How it sounds is folded until opened.
    await expect(page.getByTestId('voice-agent-tone')).toHaveCount(0);
    await page.getByTestId('voice-agent-sound-toggle').click();
    await expect(page.getByTestId('voice-agent-tone')).toBeVisible();
    await expect(page.getByTestId('voice-agent-matchTone')).toBeAttached();
    await expect(page.getByTestId('voice-agent-stability')).toHaveCount(0);
  });

  test('ElevenLabs shows its own controls with ElevenLabs defaults; OpenAI only tone and speed', async ({
    page,
  }) => {
    await reportHost(page, CATALOG);
    await page.getByTestId('voice-agent-provider-elevenlabs').click();
    await expectChosen(page, 'voice-agent-provider', 'ElevenLabs');
    await page.getByTestId('voice-agent-voice').selectOption('v-rachel');
    await page.getByTestId('voice-agent-sound-toggle').click();
    await expect(page.getByTestId('voice-agent-stability-value')).toHaveText('0.5');
    await expect(page.getByTestId('voice-agent-speed-value')).toHaveText('1×');
    await expect(page.getByTestId('voice-agent-stability-row')).toContainText('Expressive');
    await expect(page.getByTestId('voice-agent-stability-row')).toContainText('Steady');
    await expectChosen(page, 'voice-agent-eagerness', 'Normal');
    await page.getByTestId('voice-agent-provider-openai').click();
    await expectChosen(page, 'voice-agent-provider', 'OpenAI');
    await expect(page.getByTestId('voice-agent-speed-value')).toHaveText('1×');
    await expect(page.getByTestId('voice-agent-stability')).toHaveCount(0);
    await expect(page.getByTestId('voice-agent-eagerness')).toHaveCount(0);
  });

  test('Agents calling you and Calls', async ({ page }) => {
    await expect(page.getByTestId('settings-agents-calling-summary')).toHaveText('On');
    await page.getByTestId('settings-agents-calling-toggle').click();
    await expect(page.getByTestId('agents-can-call-row')).toContainText('Agents can call you');
    await expect(page.getByTestId('agent-call-auto-answer-row')).toContainText(
      'Answer automatically in hands-free',
    );
    await expect(page.getByTestId('pause-when-quiet').locator('button')).toHaveText([
      'Off',
      '2 min',
      '5 min',
      '10 min',
      '30 min',
    ]);
    await expectChosen(page, 'pause-when-quiet', 'Off');
    await page.getByTestId('pause-when-quiet-5').click();
    await expectChosen(page, 'pause-when-quiet', '5 min');
  });

  test('Call with: one setting for every call button and every voice device, Voice agent by default', async ({
    page,
  }) => {
    await expect(page.getByTestId('call-mode').locator('button')).toHaveText([
      'Chat’s agent',
      'Voice agent',
    ]);
    await expectChosen(page, 'call-mode', 'Voice agent');
    await page.getByTestId('call-mode-direct').click();
    await expectChosen(page, 'call-mode', 'Chat’s agent');
  });

  test('row labels stay readable at phone width', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await reportHost(page, CATALOG);
    await page.getByTestId('voice-agent-provider-elevenlabs').click();
    await page.getByTestId('voice-agent-voice').selectOption('v-rachel');
    await page.getByTestId('voice-agent-sound-toggle').click();
    for (const row of [
      'voice-provider',
      'voice-agent-eagerness-row',
      'voice-agent-stability-row',
    ]) {
      const box = await page.getByTestId(row).locator('.set-row-title').boundingBox();
      expect(box!.width).toBeGreaterThan(40);
      expect(box!.height).toBeLessThan(30);
    }
  });

  test('usage is one account-wide summary in tokens and credits, not dollars per host', async ({
    page,
  }) => {
    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __presenceStore: {
            getState(): {
              hosts: Record<string, { host: Record<string, unknown> | null }>;
              setHostReport(r: Record<string, unknown>): void;
            };
          };
        }
      ).__presenceStore;
      const host = store.getState().hosts['d1']!.host!;
      store.getState().setHostReport({
        ...host,
        type: 'host.host',
        voiceUsage: {
          monthUsd: 0.0412,
          monthCalls: 3,
          allUsd: 1.5,
          allCalls: 40,
          monthTokens: 12000,
          allTokens: 90000,
          monthCredits: 7400,
          allCredits: 41304,
          elevenLabsPlan: { used: 41304, limit: 185575 },
        },
      });
    });
    await expect(page.getByTestId('voice-usage-summary')).toHaveText('3 calls this month');
    await page.getByTestId('voice-usage-toggle').click();
    await expect(page.getByTestId('voice-usage-month')).toContainText(
      '3 calls · 12,000 tokens · 7,400 ElevenLabs credits',
    );
    await expect(page.getByTestId('voice-usage-plan')).toContainText(
      '41,304 of 185,575 credits used',
    );
    await expect(page.getByTestId('settings-voice-more')).not.toContainText('$');
  });

  test('a hosted provider whose key the account lacks says so, with a Set up action', async ({
    page,
  }) => {
    // The account holds an OpenAI key and no Gemini key (Settings → Connected services).
    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __preferencesStore: {
            getState(): {
              shared: {
                version: number;
                secrets: { providerKeys: Array<{ id: string; set: boolean }> };
              };
            };
            setState(s: unknown): void;
          };
        }
      ).__preferencesStore;
      const shared = store.getState().shared;
      store.setState({
        shared: {
          ...shared,
          // A newer version: a read still in flight from page load must not overwrite this.
          version: shared.version + 1,
          secrets: {
            ...shared.secrets,
            providerKeys: shared.secrets.providerKeys.map((k) => ({
              ...k,
              set: k.id === 'openai',
            })),
          },
        },
      });
    });
    const line = page.getByTestId('voice-keys');
    // A calm invitation naming what the account lacks, with a Set up action.
    await expect(line).toHaveText('Needs a Gemini key. Set up');
    await page.getByTestId('voice-agent-provider-openai').click();
    await expect(page.getByTestId('voice-keys')).toHaveCount(0);
  });
});

test.describe('Settings — Direct calls', () => {
  const mac = {
    surfaceId: 'mac-1',
    surfaceKind: 'desktop',
    label: 'MacBook Pro',
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: true,
    speechEngines: {
      stt: [
        { engine: 'parakeet', where: 'device', models: ['parakeet-tdt-0.6b-v3'] },
        { engine: 'groq', where: 'cloud', models: ['whisper-large-v3-turbo'] },
      ],
      tts: [
        { engine: 'kokoro', where: 'device', models: ['kokoro-82m'], voices: ['af_heart'] },
        {
          engine: 'elevenlabs',
          where: 'cloud',
          models: ['eleven_flash_v2_5'],
          voices: ['v-rachel'],
        },
      ],
    },
  };
  const linux = {
    surfaceId: 'linux-1',
    surfaceKind: 'web',
    label: 'Linux laptop',
    status: 'offline',
    lastHeartbeat: 1,
    isCurrent: false,
    speechEngines: { stt: [], tts: [] },
  };

  test('one setup for every device: pick each step, see what this device runs', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page, {
      payload: { devices: [mac, linux] },
      preferences: {},
    });
    await page.goto(settingsUrl('voice'));
    await page.getByTestId('call-mode-direct').click();
    await expect.poll(() => server.patches.length).toBe(1);
    expect(server.patches[0]).toEqual({ callMode: 'direct' });
    await expect(page.getByTestId('direct-stt').locator('button')).toHaveText([
      'On device',
      'Groq Whisper',
    ]);
    await expect(page.getByTestId('direct-tts')).toBeVisible();
    await page.getByTestId('direct-stt-device').click();
    await expect.poll(() => server.patches.length).toBe(2);
    expect(server.patches[1]).toEqual({ directCall: { stt: { engine: 'device' } } });
    await page.getByTestId('direct-tts-elevenlabs').click();
    await expect.poll(() => server.patches.length).toBe(3);
    expect(server.patches[2]).toEqual({
      directCall: { stt: { engine: 'device' }, tts: { engine: 'elevenlabs' } },
    });
    await page.getByTestId('direct-tts-model').selectOption('eleven_flash_v2_5');
    await page.getByTestId('direct-voice').selectOption('v-rachel');
    await page.getByTestId('direct-sound-toggle').click();
    await expect(page.getByTestId('direct-stability')).toBeVisible();
    // No device-by-device list.
    await expect(page.getByTestId('direct-linux-1-row')).toHaveCount(0);
  });
});

test.describe('Settings — Direct calls on Deepgram Flux', () => {
  const flux = {
    surfaceId: 'mac-1',
    surfaceKind: 'desktop',
    label: 'MacBook Pro',
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: true,
    speechEngines: {
      stt: [
        { engine: 'deepgram', where: 'cloud', models: ['nova-3'] },
        {
          engine: 'deepgram-flux',
          where: 'cloud',
          models: ['flux-general-en', 'flux-general-multi'],
        },
      ],
      tts: [{ engine: 'kokoro', where: 'device', models: ['kokoro-82m'], voices: ['af_heart'] }],
    },
  };

  test('Flux is a choice of hearing, and brings its own end-of-turn settings at Deepgram’s defaults', async ({
    page,
  }) => {
    const server = await stubSettingsApi(page, {
      payload: { devices: [flux] },
      preferences: { callMode: 'direct' },
    });
    await page.goto(settingsUrl('voice'));
    await expect(page.getByTestId('direct-stt').locator('button')).toHaveText([
      'On device',
      'Deepgram',
      'Deepgram Flux',
    ]);
    // Until Flux is chosen, the Smart Turn rows show and Flux's do not.
    await page.getByTestId('speech-fine-tuning-toggle').click();
    await expect(page.getByTestId('flux-eot-threshold')).toHaveCount(0);
    await expect(page.getByTestId('direct-pause')).toBeVisible();

    await page.getByTestId('direct-stt-deepgram-flux').click();
    await expect
      .poll(() => server.patches)
      .toContainEqual({ directCall: { stt: { engine: 'deepgram-flux' } } });

    // Flux ends turns itself: its three parameters replace the quiet timer and Smart Turn rows.
    await expect(page.getByTestId('direct-pause')).toHaveCount(0);
    await expect(page.getByTestId('flux-eot-threshold')).toHaveValue('0.7');
    await expect(page.getByTestId('flux-eot-timeout')).toHaveValue('5000');
    await expect(page.getByTestId('flux-eager-enabled')).not.toBeChecked();
    await expect(page.getByTestId('flux-eager-threshold')).toHaveCount(0);

    await page.getByTestId('flux-eot-timeout').fill('8000');
    await page.getByTestId('flux-eot-timeout').blur();
    await expect.poll(() => server.patches).toContainEqual({ directCallFluxEotTimeoutMs: 8000 });
    await page.getByTestId('flux-eager-enabled').click({ force: true });
    await expect
      .poll(() => server.patches)
      .toContainEqual({ directCallFluxEagerEotThreshold: 0.5 });
  });
});

test.describe('Settings — Dictation, one engine per device', () => {
  test('every device is listed with only the engines it can run', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('dictation'));
    const row = page.getByTestId('dictation-device-web-1');
    await expect(row).toContainText('This device');
    await expect(page.getByTestId('dictation-device-web-1-engine').locator('button')).toHaveText([
      'Deepgram',
      'ElevenLabs Scribe',
      'Groq',
      'Parakeet on host',
      'Whisper on host',
    ]);
    // Only the engines that transcribe word by word carry the Live mark: an icon, its words on hover.
    for (const live of ['deepgram', 'elevenlabs', 'host']) {
      await expect(
        page
          .getByTestId(`dictation-device-web-1-engine-${live}`)
          .getByTestId('dictation-live-chip'),
      ).toHaveAccessibleName('Live: words appear as you speak');
    }
    await page
      .getByTestId('dictation-device-web-1-engine-deepgram')
      .getByTestId('dictation-live-chip')
      .hover();
    await expect(page.getByTestId('app-tooltip')).toHaveText('Live: words appear as you speak');
    for (const notLive of ['groq', 'whisper']) {
      await expect(
        page
          .getByTestId(`dictation-device-web-1-engine-${notLive}`)
          .getByTestId('dictation-live-chip'),
      ).toHaveCount(0);
    }
    await expectChosen(page, 'dictation-device-web-1-engine', 'Whisper on host');
    await page.getByTestId('dictation-device-web-1-engine-deepgram').click();
    await expectChosen(page, 'dictation-device-web-1-engine', 'Deepgram');
    // Deepgram is a live engine, so tidy-up is offered, with Off first.
    await expect(page.getByTestId('dictation-tidy').locator('button').first()).toHaveText('Off');
  });

  test('Groq is a choice that names the key it still needs and has no tidy-up', async ({
    page,
  }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('dictation'));
    await page.getByTestId('dictation-device-web-1-engine-groq').click();
    await expectChosen(page, 'dictation-device-web-1-engine', 'Groq');
    await expect(page.getByTestId('dictation-web-1-keys')).toContainText('Needs a Groq key.');
    await expect(page.getByTestId('dictation-tidy')).toHaveCount(0);
  });

  test('Meetings has its own page', async ({ page }) => {
    await stubSettingsApi(page);
    await page.goto(settingsUrl('meetings'));
    await expect(page.getByTestId('meeting-engine-pills')).toBeVisible();
    await page.getByTestId('settings-nav-dictation').click();
    await expect(page.getByTestId('meeting-engine-pills')).toHaveCount(0);
  });
});
