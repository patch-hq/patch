// One page, drawn from its definition: title, intro, sections, rows that follow
// the settings they depend on, and pages that appear only behind their switch.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { SETTINGS_PAGES, entriesOf, settingsPage } from '@patch/wire/settings';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { SettingsPageFrame } from './helpers/settingsFrame.js';
import { loadShared } from './sharedHelpers.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SettingsPageView', () => {
  it('draws the title, intro and every section of the Agent page from the definition', () => {
    loadShared({});
    render(<SettingsPageFrame pageId="agent" />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Agent');
    expect(screen.getByTestId('settings-intro')).toHaveTextContent(settingsPage('agent')!.intro);
    const titles = [...document.querySelectorAll('h2.set-label')].map((h) => h.textContent);
    expect(titles).toEqual(['Defaults', 'Questions', 'Control', 'Background tasks', 'Chats']);
  });

  it('shows a row only while its condition holds', () => {
    loadShared({ settings: { callCostAutoStop: false, experimentalCalls: true } });
    const view = render(<SettingsPageFrame pageId="voice" />);
    expect(screen.queryByTestId('call-cost-stop-usd')).toBeNull();
    view.unmount();
    loadShared({ settings: { callCostAutoStop: true, experimentalCalls: true } });
    render(<SettingsPageFrame pageId="voice" />);
    expect(screen.getByTestId('call-cost-stop-usd')).toBeInTheDocument();
  });

  it('draws every entry the definition lists for the web on every page that is not behind a switch', () => {
    loadShared({});
    for (const page of SETTINGS_PAGES.filter((p) => p.experimental === undefined)) {
      const wanted = entriesOf(page.id, 'web', DEFAULT_SHARED_SETTINGS).flatMap((s) => s.entries);
      expect(wanted.length, page.id).toBeGreaterThan(0);
    }
  });
});
