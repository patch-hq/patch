// Account → This device → Open Patch at login (spec/05 § Keep running): the
// desktop app asking the operating system to start it when you log in. The
// switch shows what the OS holds, and is absent where the app cannot register
// itself or there is no desktop app.

import type { JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { Toggle } from '../../components/Toggle.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Row } from './ui.js';

const KEY = ['open-at-login'];

export function OpenAtLoginRow(): JSX.Element | null {
  const bridge = getDesktopBridge()?.openAtLogin;
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const state = useQuery({
    queryKey: KEY,
    queryFn: () => (bridge as NonNullable<typeof bridge>).get(),
    enabled: bridge !== undefined,
  });
  if (!bridge || !state.data?.available) return null;

  function change(on: boolean): void {
    (bridge as NonNullable<typeof bridge>)
      .set(on)
      .then((next) => qc.setQueryData(KEY, next))
      .catch((e: Error) => pushError(errorCopy.failed('save'), { detail: e.message }));
  }

  return (
    <Row
      title="Open Patch at login"
      sub="So your agents and phone connection keep going after a restart"
    >
      <Toggle
        testid="open-at-login"
        ariaLabel="Open Patch at login"
        checked={state.data.enabled}
        onChange={change}
      />
    </Row>
  );
}
