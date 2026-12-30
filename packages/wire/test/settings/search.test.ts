import { describe, expect, it } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, PROVIDER_KEYS, type SharedSettings } from '../../src/index.js';
import {
  entriesOf,
  searchSettings,
  settingsPagesFor,
  type Platform,
} from '../../src/settings/index.js';

const with_ = (patch: Partial<SharedSettings>): SharedSettings => ({
  ...DEFAULT_SHARED_SETTINGS,
  ...patch,
});
const find = (
  query: string,
  platform: Platform = 'web',
  s = DEFAULT_SHARED_SETTINGS,
): ReturnType<typeof searchSettings> => searchSettings(query, platform, s);
const titles = (...args: Parameters<typeof find>): string[] => find(...args).map((h) => h.title);

describe('searchSettings', () => {
  it('finds nothing for no words', () => {
    expect(find('')).toEqual([]);
    expect(find('  ')).toEqual([]);
    expect(find('zebra')).toEqual([]);
  });

  it('puts named settings first, then the pages about it', () => {
    expect(find('phone')).toEqual(
      expect.arrayContaining([
        {
          pageId: 'notifications',
          setting: 'send-to-phone-after',
          title: 'Send to my phone after',
          detail: 'Notifications',
        },
      ]),
    );
    const found = titles('phone');
    expect(found.indexOf('Send to my phone after')).toBeLessThan(found.indexOf('Linked devices'));
  });

  it.each(['web', 'desktop', 'phone'] as const)(
    'finds every setting %s shows by its own name',
    (platform) => {
      for (const page of settingsPagesFor(platform, DEFAULT_SHARED_SETTINGS)) {
        for (const { entries } of entriesOf(page.id, platform, DEFAULT_SHARED_SETTINGS)) {
          for (const { id, entry } of entries) {
            const name = entry.kind === 'prompt' ? entry.title : entry.label;
            expect(name, id).toBeTruthy();
            const hits = find(name!, platform).filter((h) => h.pageId === page.id);
            expect(
              hits.some((h) => h.setting === id || (h.title === name && h.setting === undefined)),
              id,
            ).toBe(true);
          }
        }
      }
    },
  );

  it('matches every word, in any order and case, across the name and where it is', () => {
    expect(titles('PHONE send')).toContain('Send to my phone after');
    expect(titles('notifications lock')).toContain('Send to my phone after');
    expect(titles('phone zebra')).toEqual([]);
  });

  it('finds a setting by its section, its hint and its choices', () => {
    expect(titles('snooze wake')).toEqual(expect.arrayContaining(['Morning', 'Evening']));
    expect(titles('provider memory')).toContain('Keep session history for archived chats');
    expect(titles('Europe/London')).toContain('Time zone');
  });

  it("does not list a whole page's settings for the page's name", () => {
    expect(find('connected services').map((h) => h.setting ?? h.pageId)).toEqual(['services']);
  });

  it('finds the settings drawn inside a bespoke row', () => {
    for (const { label } of PROVIDER_KEYS) {
      expect(find(label)).toContainEqual({
        pageId: 'services',
        setting: 'provider-keys',
        title: label,
        detail: 'Connected services',
      });
    }
    expect(
      searchSettings('zen', 'web', DEFAULT_SHARED_SETTINGS, { 'shortcuts-list': ['Zen mode'] }),
    ).toEqual([
      { pageId: 'shortcuts', setting: 'shortcuts-list', title: 'Zen mode', detail: 'Shortcuts' },
    ]);
  });

  it('keeps to what the app shows now', () => {
    expect(titles('address word')).toEqual([]);
    expect(titles('address word', 'web', with_({ experimentalManager: true }))).toEqual([
      'Address word',
    ]);
    expect(titles('open at login', 'desktop')).toContain('Open at login');
    expect(titles('open at login', 'web')).toEqual([]);
    const callsWith = (provider: 'local' | 'gemini'): SharedSettings =>
      with_({
        experimentalCalls: true,
        callMode: 'proxy',
        voiceAgent: { ...DEFAULT_SHARED_SETTINGS.voiceAgent, provider },
      });
    expect(titles('thinking model', 'web', callsWith('local'))).toEqual(['Thinking model']);
    expect(titles('thinking model', 'web', callsWith('gemini'))).toEqual([]);
  });
});
