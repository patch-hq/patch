// Settings → Experimental features: a home for half-finished work. Each feature
// has its own switch, all off until the account turns them on. The switches are
// account-wide (shared settings), so every surface agrees.

import type { JSX } from 'react';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Toggle } from '../../components/Toggle.js';
import { Group, Row, SettingsPage } from './ui.js';
import { EXPERIMENTAL_FEATURES, errorCopy } from '@patch/wire';

export function ExperimentalPage(): JSX.Element {
  const preferences = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);

  return (
    <SettingsPage
      intro="Features that aren't finished yet. Each one has its own switch."
      title="Experimental features"
      testid="settings-experimental-page"
    >
      <Group testid="settings-experimental">
        {EXPERIMENTAL_FEATURES.map((f) => (
          <Row key={f.key} title={f.label} sub={f.description}>
            <Toggle
              checked={preferences[f.key]}
              disabled={!loaded}
              onChange={(next) => {
                void update({ [f.key]: next }).catch((e: Error) =>
                  pushError(errorCopy.title('settingsNotSaved'), { detail: e.message }),
                );
              }}
              testid={`experimental-${f.key.slice('experimental'.length).toLowerCase()}`}
            />
          </Row>
        ))}
      </Group>
    </SettingsPage>
  );
}
