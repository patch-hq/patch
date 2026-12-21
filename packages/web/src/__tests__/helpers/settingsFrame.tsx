import { api, requirePreferences } from '@patch/client';
import { vi, type MockInstance } from 'vitest';
import type { JSX, ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsPageView } from '../../routes/settings/SettingsPageView.js';
import { SettingsNavProvider } from '../../routes/settings/ui.js';

/** What `SettingsRoute` gives a page it renders: a router and the settings navigation. */
export function SettingsFrame({
  children,
  show = () => {},
  initialEntries,
}: {
  children: ReactNode;
  show?: (page: string | null, host?: string) => void;
  initialEntries?: string[];
}): JSX.Element {
  return (
    <MemoryRouter initialEntries={initialEntries}>
      <SettingsNavProvider value={show}>{children}</SettingsNavProvider>
    </MemoryRouter>
  );
}

/** A Settings page drawn from its definition, as `SettingsRoute` draws it. */
export function SettingsPageFrame({ pageId }: { pageId: string }): JSX.Element {
  return (
    <SettingsFrame>
      <SettingsPageView pageId={pageId} />
    </SettingsFrame>
  );
}

/** Every settings write goes to the server through `api.setPreferences`; this answers it as committed, or refuses it. */
export function spySave(refuse?: Error): MockInstance<typeof api.setPreferences> {
  const spy = vi.spyOn(api, 'setPreferences');
  return refuse
    ? spy.mockRejectedValue(refuse)
    : spy.mockImplementation(
        async (patch) => ({ preferences: { ...requirePreferences(), ...patch } }) as never,
      );
}
