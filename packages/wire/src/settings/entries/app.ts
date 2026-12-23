// App: updates, experimental switches, bug reports and this account.

import { EXPERIMENTAL_FEATURES, type ExperimentalFeatureKey } from '../../events.js';
import { choice, custom, local, toggle } from '../define.js';
import { timeZoneChoices } from '../../account-timezone.js';
import type { ToggleEntry } from '../types.js';

const webAndDesktop = ['web'] as const;
const phoneOnly = ['phone'] as const;

type ExperimentalId<K extends string> = K extends `experimental${infer R}`
  ? `experimental-${Lowercase<R>}`
  : never;

type ExperimentalEntries = {
  [F in (typeof EXPERIMENTAL_FEATURES)[number] as ExperimentalId<F['key']>]: ToggleEntry;
};

/** One switch per feature in the wire list, so a new feature is a line there and nowhere else. */
export const EXPERIMENTAL_ENTRIES = Object.fromEntries(
  EXPERIMENTAL_FEATURES.map((f) => [
    `experimental-${f.key.slice('experimental'.length).toLowerCase()}`,
    toggle({
      path: f.key satisfies ExperimentalFeatureKey,
      label: f.label,
      hint: f.description,
      ...('setup' in f ? { setup: f.setup } : {}),
    }),
  ]),
) as ExperimentalEntries;

export const APP_ENTRIES = {
  'shortcuts-list': local({ label: 'Shortcuts', platforms: webAndDesktop }),

  'updates-status': custom({ label: 'Version' }),
  'auto-update-toggle': toggle({
    path: 'autoUpdateHosts',
    label: 'Update automatically',
    hint: (s) => (s.autoUpdateHosts ? 'Hosts and server update together' : null),
  }),
  'release-channel': custom({ label: 'Include development builds' }),
  'updates-hosts': custom({ label: 'Hosts' }),
  'updates-phone': local({ label: 'This phone', platforms: phoneOnly }),
  'updates-exit-log': local({ label: 'Exits', platforms: phoneOnly }),
  'updates-updater-log': local({ label: 'Updater log', platforms: phoneOnly }),

  ...EXPERIMENTAL_ENTRIES,

  'issue-reporting': custom({ label: 'File errors automatically' }),
  'share-crash-reports': local({ label: 'Share crash reports', platforms: phoneOnly }),

  'report-problem': custom({ label: 'Report a problem' }),

  'account-device': custom({ label: 'This device' }),
  'account-details': custom({ label: 'Account' }),
  'account-remote': custom({ label: 'Remote access', platforms: webAndDesktop }),
  'account-connection': custom({ label: 'Connection to the server', platforms: phoneOnly }),
  'sync-position-toggle': toggle({
    path: 'syncPosition',
    label: 'Open where I left off on other devices',
    hint: 'Switching device opens the chat and place you were last at.',
  }),
  'timezone-select': choice({
    path: 'timezone',
    label: 'Time zone',
    hint: 'Agents and voice give times in this zone.',
    options: (s) => [
      ...(s.timezone === '' ? [{ value: '', label: 'Not set' }] : []),
      ...timeZoneChoices(s.timezone).map((value) => ({ value, label: value })),
    ],
    control: { web: 'select', phone: 'picker' },
  }),
  'account-handover': local({ label: 'Handover', platforms: phoneOnly }),
} as const;
