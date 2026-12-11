import type { JSX, ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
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
