// The reach switch (spec/09 § Reaching the user), shown in the Manager view's
// header beside its settings button (spec/14 § Manager view).
//
// It lives here rather than in Settings because it is changed for a couple of
// hours at a time — before a drive, before an afternoon of plastering — not
// configured once. It is account-wide, so every surface shows the same value.

import type { JSX } from 'react';
import { Bell, Volume2 } from 'lucide-react';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { ensureVoiceReady } from '../lib/voiceReadiness.js';
import { errorCopy } from '@patch/wire';

// Notify and Auto-notify are terms of art, so each carries one line saying what the mode does (spec/14 § Copy).
const NOTIFY_TIP = 'Patch notifies you and rings; it never speaks unprompted';
const AUTO_TIP = 'Patch may also speak interrupts aloud without being accepted';

export function ReachSwitch(): JSX.Element {
  const reach = usePreferencesStore((s) => s.preferences.reach);
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const auto = reach === 'auto-notify';

  return (
    <button
      type="button"
      className={`reach-switch ${auto ? 'auto' : ''}`}
      data-testid="reach-switch"
      disabled={!loaded}
      aria-pressed={auto}
      title={auto ? AUTO_TIP : NOTIFY_TIP}
      onClick={() => {
        // Spoken alerts are checked the moment they are asked for, not when the first one plays.
        if (!auto && !ensureVoiceReady({ feature: 'spoken-alert' })) return;
        void update({ reach: auto ? 'notify' : 'auto-notify' }).catch((e: Error) =>
          pushError(errorCopy.title('settingsNotSaved'), { detail: e.message }),
        );
      }}
    >
      {auto ? <Volume2 size={14} aria-hidden /> : <Bell size={14} aria-hidden />}
      {auto ? 'Auto-notify' : 'Notify'}
    </button>
  );
}
