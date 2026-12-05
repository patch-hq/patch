// The first-use setup window (spec/07 § First use). Opened by openFeatureSetup;
// one window, whatever the feature: what it is, the real choices with what each
// costs, `Later` and one primary action. Starting closes it and the work goes
// to the bell.

import { useEffect, useMemo, useState, type JSX } from 'react';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { setupOptions, titleFor } from '../lib/featureSetup.js';
import { ModalOverlay } from './ModalOverlay.js';
import { errorCopy } from '@patch/wire';

export function FeatureSetupModal(): JSX.Element | null {
  const request = useFeatureSetupStore((s) => s.request);
  const close = useFeatureSetupStore((s) => s.close);
  const hosts = usePresenceStore((s) => s.hosts);
  const [localBytes, setLocalBytes] = useState<number | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);

  // What Parakeet on this computer costs: nothing when it is already there.
  useEffect(() => {
    setChoice(null);
    setKey('');
    setLocalBytes(null);
    const stt = getDesktopBridge()?.localStt;
    if (request?.feature !== 'dictation' || !stt) return;
    let live = true;
    void stt.status().then(
      (s) => live && setLocalBytes(s.installed ? null : s.downloadBytes),
      (e: Error) =>
        useUiStore
          .getState()
          .pushError(errorCopy.title('speechModelFailed'), { detail: e.message }),
    );
    return () => {
      live = false;
    };
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, close]);

  const options = useMemo(
    () => (request ? setupOptions(request, { hosts, localDownloadBytes: localBytes }) : []),
    [request, hosts, localBytes],
  );
  if (!request) return null;
  const selected =
    options.find((o) => o.id === choice && o.unavailable === undefined) ??
    options.find((o) => o.unavailable === undefined) ??
    null;

  async function start(): Promise<void> {
    if (!selected) return;
    setBusy(true);
    try {
      await selected.start(key);
      close();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('set up'), { detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalOverlay testId="feature-setup-overlay">
      <div className="modal-backdrop" data-testid="feature-setup-backdrop" onClick={close} />
      <div
        className="fs-modal"
        data-testid="feature-setup"
        role="dialog"
        aria-modal="true"
        aria-label={titleFor(request)}
      >
        <h2>{titleFor(request)}</h2>
        {options.length === 0 ? (
          <p className="fs-hint" data-testid="feature-setup-empty">
            Nothing to set up here yet.
          </p>
        ) : (
          <div className="fs-choices" role="radiogroup" aria-label={titleFor(request)}>
            {options.map((o) => (
              <label
                key={o.id}
                className={`fs-choice${selected?.id === o.id ? ' checked' : ''}${o.unavailable ? ' off' : ''}`}
                data-testid={`feature-setup-${o.id}`}
              >
                <input
                  type="radio"
                  name="feature-setup"
                  checked={selected?.id === o.id}
                  disabled={o.unavailable !== undefined}
                  onChange={() => setChoice(o.id)}
                />
                <span>
                  <span className="fs-choice-title">{o.title}</span>
                  <span className="fs-hint">{o.unavailable ?? o.hint}</span>
                  {selected?.id === o.id && o.key ? (
                    <input
                      type="password"
                      className="fs-key"
                      data-testid="feature-setup-key"
                      aria-label={o.key.label}
                      placeholder={o.key.label}
                      value={key}
                      autoFocus
                      onChange={(e) => setKey(e.target.value)}
                    />
                  ) : null}
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="fs-footer">
          <button
            type="button"
            className="fs-later"
            data-testid="feature-setup-later"
            onClick={close}
          >
            Later
          </button>
          <button
            type="button"
            className="welcome-primary"
            data-testid="feature-setup-start"
            disabled={
              busy || selected === null || (selected.key !== undefined && key.trim() === '')
            }
            onClick={() => void start()}
          >
            {selected?.cta ?? 'Download'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
