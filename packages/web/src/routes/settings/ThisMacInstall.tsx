import type { JSX } from 'react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { Group } from './ui.js';

/**
 * The desktop app offering to make its own Mac a host (spec/02 § Desktop app
 * and the local host). Shown only in the desktop shell, and only while this
 * Mac has no host; once it has one it is a row in the list like any other.
 */
export function ThisMacInstall(): JSX.Element | null {
  const bridge = getDesktopBridge()?.localHost;
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['local-host-status'],
    queryFn: () => (bridge as NonNullable<typeof bridge>).status(),
    enabled: bridge !== undefined,
  });
  const [installing, setInstalling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The name step: null until Install is pressed, then the editable name.
  const [name, setName] = useState<string | null>(null);
  // A host that is connected right now is this Mac running chats, however it was
  // started; offering to install one would contradict the list below.
  const running = usePresenceStore((s) =>
    status.data?.hostId ? (s.hosts[status.data.hostId]?.online ?? false) : false,
  );
  if (!bridge || !status.data || status.data.installed || running) return null;

  async function askName(): Promise<void> {
    setFailure(null);
    try {
      setName(await (bridge as NonNullable<typeof bridge>).defaultName());
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  }

  async function install(): Promise<void> {
    setInstalling(true);
    setFailure(null);
    try {
      const { nonce } = await api.hostPairStart();
      const result = await (bridge as NonNullable<typeof bridge>).install(nonce, name ?? undefined);
      if (!result.ok) setFailure(result.output.trim() || `the installer exited ${result.exitCode}`);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
      await qc.invalidateQueries({ queryKey: ['local-host-status'] });
    }
  }

  return (
    <Group label="This Mac" testid="this-mac">
      <div className="set-row">
        <div className="set-row-head">
          <div className="set-row-text">
            <span className="set-row-title">Host</span>
            <span className="set-sub">
              Not installed. Install runs chats on this Mac and keeps them going when Patch is
              closed.
            </span>
          </div>
          {name === null ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="this-mac-install"
              onClick={() => void askName()}
            >
              Install
            </button>
          ) : null}
        </div>
      </div>
      {name !== null ? (
        <div className="set-row">
          <div className="set-row-head">
            <input
              type="text"
              className="set-word set-host-name"
              aria-label="Machine name"
              data-testid="this-mac-name"
              value={name}
              disabled={installing}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              data-testid="this-mac-confirm"
              disabled={installing || !name.trim()}
              onClick={() => void install()}
            >
              {installing ? 'Installing…' : 'Install'}
            </button>
          </div>
        </div>
      ) : null}
      {failure ? (
        <pre className="set-pre" data-testid="this-mac-error">
          {failure.split('\n').slice(-12).join('\n')}
        </pre>
      ) : null}
    </Group>
  );
}
