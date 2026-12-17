// SettingsRoute: the Settings shell (design/settings-redesign).
//
// A left nav of pages grouped Agents / Setup / System, and the chosen page
// beside it. On a phone the nav IS the first screen: a full-width list, and a
// page opens over it with a back arrow (pure CSS, `.settings-route.open`).
//
// The chosen page is data on the tab's ref, and changing it is a navigation of
// this same tab, so Back returns to the previous page. The pages live in
// ./settings/, one file each; this file owns what they share: the account
// settings poll that keeps the preferences store in step with the server, and
// the nav.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import {
  ADVANCED_GROUP,
  DEFAULT_SETTINGS_PAGE,
  visibleSettingsPages,
  EXPERIMENTAL_SETTINGS_PAGES,
  type SettingsPageId,
} from './settings/pages.js';
import { PageFind } from '../components/PageFind.js';
import {
  RequestedHostProvider,
  RequestedPromptProvider,
  SettingsNavProvider,
} from './settings/ui.js';
import { useBehind } from './settings/UpdatesPage.js';
import { ChatsPage } from './settings/ChatsPage.js';
import { AgentPage } from './settings/AgentPage.js';
import { McpPage } from './settings/McpPage.js';
import { MemoriesPage } from './settings/MemoriesPage.js';
import { ProviderSettingsPage } from './settings/ProviderSettingsPage.js';
import { ManagerPage } from './settings/ManagerPage.js';
import { ExperimentalPage } from './settings/ExperimentalPage.js';
import { GoalsPage } from './settings/GoalsPage.js';
import { VoicePage } from './settings/VoicePage.js';
import { DictationPage } from './settings/DictationPage.js';
import { MeetingsPage } from './settings/MeetingsPage.js';
import { ShortcutsPage } from './settings/ShortcutsPage.js';
import { HooksPage } from './settings/HooksPage.js';
import { ComputerUsePage } from './settings/ComputerUsePage.js';
import { HostsPage } from './settings/HostsPage.js';
import { ServerPage } from './settings/ServerPage.js';
import { AgentIdentityPage } from './settings/AgentIdentityPage.js';
import { ProvidersPage } from './settings/ProvidersPage.js';
import { ServicesPage } from './settings/ServicesPage.js';
import { DevicesPage } from './settings/DevicesPage.js';
import { NotificationsPage } from './settings/NotificationsPage.js';
import { UpdatesPage } from './settings/UpdatesPage.js';
import { AccountPage } from './settings/AccountPage.js';
import { JobsPage } from './settings/JobsPage.js';
import { PromptsPage } from './settings/PromptsPage.js';
import { BugReportsPage } from './settings/BugReportsPage.js';
import { ReportProblemPage } from './settings/ReportProblemPage.js';

const PAGE_COMPONENTS: Record<SettingsPageId, () => JSX.Element> = {
  chats: ChatsPage,
  agent: AgentPage,
  mcp: McpPage,
  'provider-settings': ProviderSettingsPage,
  memories: MemoriesPage,
  prompts: PromptsPage,
  manager: ManagerPage,
  goals: GoalsPage,
  jobs: JobsPage,
  dictation: DictationPage,
  meetings: MeetingsPage,
  voice: VoicePage,
  shortcuts: ShortcutsPage,
  hooks: HooksPage,
  computer: ComputerUsePage,
  server: ServerPage,
  hosts: HostsPage,
  identity: AgentIdentityPage,
  providers: ProvidersPage,
  services: ServicesPage,
  notifications: NotificationsPage,
  devices: DevicesPage,
  experimental: ExperimentalPage,
  updates: UpdatesPage,
  bugs: BugReportsPage,
  report: ReportProblemPage,
  account: AccountPage,
};

function isPageId(page: string): page is SettingsPageId {
  return page in PAGE_COMPONENTS;
}

interface SettingsRouteProps {
  /** The page on screen; none is the phone-width nav list (desktop still shows the default beside it). */
  page: string | undefined;
  /** A host for the Hosts page to show. */
  host?: string | undefined;
  /** A prompt for the Prompts page to scroll to. */
  prompt?: string | undefined;
  tabId: string;
}

export function SettingsRoute({ page, host, prompt, tabId }: SettingsRouteProps): JSX.Element {
  if (page !== undefined && !isPageId(page)) throw new Error(`Unknown settings page "${page}"`);
  const current = page ?? null;
  const mainRef = useRef<HTMLDivElement>(null);
  const show = (next: SettingsPageId | null, nextHost?: string): void =>
    useLayoutStore.getState().navigate(tabId, {
      kind: 'settings',
      ...(next === null ? {} : { page: next }),
      ...(nextHost === undefined ? {} : { host: nextHost }),
    });

  const {
    data: settings,
    error,
    refetch,
  } = useQuery({ queryKey: ['settings'], queryFn: () => api.settings(), refetchInterval: 15_000 });

  // One source of truth for the account preferences: whatever this poll last
  // saw. The store is what the Manager, Agent and Voice pages' controls and a
  // quiet voice call all read, so it must not drift from the server behind them.
  const setPreferences = usePreferencesStore((s) => s.set);
  const preferences = settings?.preferences;
  useEffect(() => {
    if (preferences) setPreferences(preferences);
  }, [preferences, setPreferences]);

  if (error) {
    return (
      <div className="route-error" data-testid="settings-error">
        Failed to load settings: {(error as Error).message}
        <button type="button" className="btn btn-lg" onClick={() => refetch()}>
          Retry
        </button>
      </div>
    );
  }

  const Current = PAGE_COMPONENTS[current ?? DEFAULT_SETTINGS_PAGE];
  return (
    <SettingsNavProvider value={show}>
      <RequestedHostProvider value={host}>
        <RequestedPromptProvider value={prompt}>
          <main
            className={`settings-route${current ? ' open' : ''}`}
            data-testid="settings-route"
            data-page={current ?? 'index'}
          >
            <SettingsNav current={current ?? DEFAULT_SETTINGS_PAGE} onSelect={(p) => show(p)} />
            <PageFind streamRef={mainRef} label="settings" />
            <div className="set-main" data-testid="settings-main" ref={mainRef}>
              <SecretsProblem />
              <Current />
            </div>
          </main>
        </RequestedPromptProvider>
      </RequestedHostProvider>
    </SettingsNavProvider>
  );
}

/** The server cannot read its stored accounts and keys, so no host is sent settings. */
function SecretsProblem(): JSX.Element | null {
  const problem = usePreferencesStore((s) => s.shared?.problem);
  if (!problem) return null;
  return (
    <p className="set-warning" role="alert" data-testid="settings-secrets-problem">
      {problem}
    </p>
  );
}

function SettingsNav({
  current,
  onSelect,
}: {
  current: SettingsPageId;
  onSelect: (p: SettingsPageId) => void;
}): JSX.Element {
  const behind = useBehind();
  const prefs = usePreferencesStore((s) => s.preferences);
  const pages = visibleSettingsPages(prefs);
  // Advanced pages stay folded until asked for — or until one is on screen.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedCurrent = pages.some((p) => p.group === ADVANCED_GROUP && p.id === current);
  const showAdvanced = advancedOpen || advancedCurrent;
  let lastGroup = '';
  return (
    <nav className="set-nav" data-testid="settings-nav" aria-label="Settings">
      <h1 className="set-nav-title" data-testid="settings-title">
        Settings
      </h1>
      {pages.map((p) => {
        const isAdvanced = p.group === ADVANCED_GROUP;
        const heading =
          p.group !== lastGroup ? (
            isAdvanced ? (
              <button
                type="button"
                className="set-label"
                key={`g-${p.group}`}
                aria-expanded={showAdvanced}
                disabled={advancedCurrent}
                data-testid="settings-nav-advanced"
                onClick={() => setAdvancedOpen((o) => !o)}
              >
                {p.group} {showAdvanced ? '▾' : '▸'}
              </button>
            ) : (
              <h2 className="set-label" key={`g-${p.group}`}>
                {p.group}
              </h2>
            )
          ) : null;
        lastGroup = p.group;
        if (isAdvanced && !showAdvanced) return [heading];
        return [
          heading,
          <button
            key={p.id}
            type="button"
            onClick={() => onSelect(p.id)}
            className={p.id === current ? 'on' : undefined}
            aria-current={p.id === current ? 'page' : undefined}
            data-testid={`settings-nav-${p.id}`}
          >
            <span>{p.title}</span>
            {EXPERIMENTAL_SETTINGS_PAGES[p.id] !== undefined ? (
              <i className="set-exp-dot" title="Experimental" aria-label="Experimental" />
            ) : null}
            {p.id === 'updates' && behind.length > 0 ? (
              <i className="set-pip" data-testid="settings-nav-updates-pip" aria-label="Behind" />
            ) : null}
          </button>,
        ];
      })}
    </nav>
  );
}
