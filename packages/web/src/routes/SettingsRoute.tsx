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

import { usePreferencesStore, usePreference } from '@patch/client';
import type { JSX } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { settingsPage, settingsPagesFor, type SettingsHit } from '@patch/wire/settings';
import { useLayoutStore } from '../stores/layoutStore.js';
import { PageFind } from '../components/PageFind.js';
import {
  RequestedHostProvider,
  RequestedPromptProvider,
  SettingsNavProvider,
} from './settings/ui.js';
import { RequestedSettingProvider } from './settings/SettingAnchor.js';
import { SettingsSearchField, SettingsSearchResults } from './settings/SettingsSearch.js';
import { SettingsPageView, useSettingsPlatform } from './settings/SettingsPageView.js';
import { useBehind } from './settings/UpdatesRows.js';

/** The page `/settings` itself shows beside the nav on a wide screen. */
const DEFAULT_SETTINGS_PAGE = 'providers';

/** Expert pages, folded away in the nav until asked for. */
const ADVANCED_GROUP = 'Advanced';

interface SettingsRouteProps {
  /** The page on screen; none is the phone-width nav list (desktop still shows the default beside it). */
  page: string | undefined;
  /** A host for the Hosts page to show. */
  host?: string | undefined;
  /** A prompt for the Prompts page to scroll to. */
  prompt?: string | undefined;
  /** A setting for its page to scroll to. */
  setting?: string | undefined;
  tabId: string;
}

export function SettingsRoute({
  page,
  host,
  prompt,
  setting,
  tabId,
}: SettingsRouteProps): JSX.Element {
  const current = page === undefined ? null : (settingsPage(page)?.id ?? null);
  if (page !== undefined && current === null) throw new Error(`Unknown settings page "${page}"`);
  const mainRef = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState(0);
  const requestedSetting = useMemo(() => ({ id: setting, request }), [setting, request]);
  const show = (next: string | null, nextHost?: string): void =>
    useLayoutStore.getState().navigate(tabId, {
      kind: 'settings',
      ...(next === null ? {} : { page: next }),
      ...(nextHost === undefined ? {} : { host: nextHost }),
    });
  const showHit = (hit: SettingsHit): void => {
    useLayoutStore.getState().navigate(tabId, {
      kind: 'settings',
      page: hit.pageId,
      ...(hit.setting === undefined ? {} : { setting: hit.setting }),
    });
    setRequest((n) => n + 1);
  };

  // The preferences stay current through `settings.changed`; what only a read gives (linked
  // devices, push, the daemon) is read when the page opens.
  useEffect(() => void usePreferencesStore.getState().load(), []);

  return (
    <SettingsNavProvider value={show}>
      <RequestedHostProvider value={host}>
        <RequestedPromptProvider value={prompt}>
          <main
            className={`settings-route${current ? ' open' : ''}`}
            data-testid="settings-route"
            data-page={current ?? 'index'}
          >
            <SettingsNav
              current={current ?? DEFAULT_SETTINGS_PAGE}
              onSelect={(p) => show(p)}
              onSelectHit={showHit}
            />
            <PageFind streamRef={mainRef} label="settings" />
            <div className="set-main" data-testid="settings-main" ref={mainRef}>
              <SecretsProblem />
              <RequestedSettingProvider value={requestedSetting}>
                <SettingsPageView pageId={current ?? DEFAULT_SETTINGS_PAGE} />
              </RequestedSettingProvider>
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
  onSelectHit,
}: {
  current: string;
  onSelect: (p: string) => void;
  onSelectHit: (hit: SettingsHit) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  return (
    <nav className="set-nav" data-testid="settings-nav" aria-label="Settings">
      <h1 className="set-nav-title" data-testid="settings-title">
        Settings
      </h1>
      <SettingsSearchField query={query} onChange={setQuery} />
      {query.trim() === '' ? (
        <SettingsPageList current={current} onSelect={onSelect} />
      ) : (
        <SettingsSearchResults query={query} current={current} onSelect={onSelectHit} />
      )}
    </nav>
  );
}

function SettingsPageList({
  current,
  onSelect,
}: {
  current: string;
  onSelect: (p: string) => void;
}): JSX.Element {
  const behind = useBehind();
  const prefs = usePreference((p) => p);
  const pages = settingsPagesFor(useSettingsPlatform(), prefs);
  // Advanced pages stay folded until asked for — or until one is on screen.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedCurrent = pages.some((p) => p.group === ADVANCED_GROUP && p.id === current);
  const showAdvanced = advancedOpen || advancedCurrent;
  let lastGroup = '';
  return (
    <>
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
            {p.experimental !== undefined ? (
              <i className="set-exp-dot" title="Experimental" aria-label="Experimental" />
            ) : null}
            {p.id === 'updates' && behind.length > 0 ? (
              <i className="set-pip" data-testid="settings-nav-updates-pip" aria-label="Behind" />
            ) : null}
          </button>,
        ];
      })}
    </>
  );
}
