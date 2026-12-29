// LinkDeviceQr — spec/14 `/settings` "Link a device" + spec/10 § Surface
// linking. Any already-linked surface can link another, so this is available
// from desktop. Mints a genuine, single-use, server-issued surface-pairing
// nonce (POST /api/auth/pair/start) and renders it as a scannable QR. The QR
// encodes a real pairing payload (`patch-pair://…`, spec/05 § Canonical QR
// payload), NOT a placeholder — the new surface (phone app) scans it to complete pairing
// (POST /api/auth/pair/complete). NO FALLBACK: a mint failure surfaces a red
// retry banner rather than a decorative image.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useQuery } from '@tanstack/react-query';
import { encodePairingUri } from '@patch/wire';
import { api } from '../api/rest.js';
import { COPY_FAILED, useCopy } from '../lib/useCopy.js';
import { serverOrigin } from '../lib/serverOrigin.js';
import { useQueryView } from '../lib/useQueryView.js';
import { LoadState } from './LoadState.js';

/** Wait this long after a failed re-make of an expired code before trying again. */
const REMINT_RETRY_MS = 10_000;

/**
 * The pairing code the QR encodes: the one the server made, which knows how a
 * new device should reach it (its public address, else its relay); failing that,
 * the origin this surface is itself talking to.
 */
function buildPairingPayload(issued: { nonce: string; uri?: string }): string {
  return issued.uri ?? encodePairingUri({ nonce: issued.nonce, server: serverOrigin() });
}

/**
 * The panel. Mounting it mints the nonce — don't mint pairing codes on every
 * Settings visit, so the Devices page mounts this only when "Link a device" is
 * pressed, and `onClose` unmounts it.
 */
export function LinkDeviceQr({ onClose }: { onClose: () => void }): JSX.Element {
  // Phone scans a QR; Computer types eight characters (spec/10 § Surface linking).
  const [target, setTarget] = useState<'phone' | 'computer'>('phone');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Mint the nonce. Re-mint ~30s before the 5-min nonce TTL elapses so the QR
  // stays scannable while the panel is open.
  const read = useQuery({
    queryKey: ['surface-pair-nonce', target],
    queryFn: () => api.surfacePairStart(target === 'computer'),
    // A typed code is re-made the moment it runs out (below); a QR a little early.
    refetchInterval: target === 'phone' ? 4.5 * 60 * 1000 : false,
    refetchOnWindowFocus: false,
  });

  const { data, error, refetch } = read;
  const { view, retry } = useQueryView(read, ['surface-pair-nonce', target]);

  const payload = data ? buildPairingPayload(data) : null;
  // The raw code is never shown (it is long); Copy code puts it on the clipboard
  // and answers, whether or not the browser allows that.
  const copy = useCopy(payload ?? '');

  useEffect(() => {
    if (!payload || !canvasRef.current) return;
    let cancelled = false;
    QRCode.toCanvas(canvasRef.current, payload, { width: 220, margin: 1 }, (err) => {
      if (cancelled) return;
      setRenderError(err ? err.message : null);
    });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const [left, setLeft] = useState<number | null>(null);
  const expiresAt = target === 'computer' ? (data?.expiresAt ?? null) : null;
  // A code that has run out is re-made once at a time: never while one is
  // already being made, and a failed attempt waits before the next, so a slow or
  // failing server is not asked every second.
  const refetchingRef = useRef(false);
  const retryAt = useRef(0);
  useEffect(() => {
    if (expiresAt === null) return;
    const tick = (): void => {
      const ms = expiresAt - Date.now();
      setLeft(Math.max(0, Math.ceil(ms / 1000)));
      if (ms <= 0 && !refetchingRef.current && Date.now() >= retryAt.current) {
        refetchingRef.current = true;
        void refetch({ cancelRefetch: false }).then((r) => {
          refetchingRef.current = false;
          if (r.isError) retryAt.current = Date.now() + REMINT_RETRY_MS;
        });
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [expiresAt, refetch]);

  const switcher = (
    <div className="set-seg" role="tablist" data-testid="link-device-target">
      {(['phone', 'computer'] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          aria-selected={target === t}
          className={target === t ? 'on' : ''}
          data-testid={`link-device-${t}`}
          onClick={() => setTarget(t)}
        >
          {t === 'phone' ? 'Phone' : 'Computer'}
        </button>
      ))}
    </div>
  );

  const close = (
    <div className="set-actions">
      <button
        type="button"
        className="btn btn-ghost"
        data-testid="link-device-close"
        onClick={onClose}
      >
        Close
      </button>
    </div>
  );

  if (error && view !== 'waiting') {
    return (
      <div className="set-pair" data-testid="link-device">
        {switcher}
        <p className="set-error" data-testid="link-device-error">
          Could not issue a pairing code: {(error as Error).message}
          <button type="button" className="btn" onClick={retry}>
            Retry
          </button>
        </p>
        {close}
      </div>
    );
  }

  return (
    <div className="set-pair" data-testid="link-device">
      {switcher}
      {target === 'computer' && data ? (
        <div className="set-typed" data-testid="link-device-typed">
          <div className="set-bigcode" data-testid="link-device-short">
            {data.code ?? ''}
          </div>
          <p className="muted" data-testid="link-device-waiting">
            Waiting · expires in {Math.floor((left ?? 0) / 60)}:
            {String((left ?? 0) % 60).padStart(2, '0')}
          </p>
        </div>
      ) : !data ? (
        view === 'loading' ? (
          <p className="muted" data-testid="link-device-loading">
            Issuing a pairing code…
          </p>
        ) : (
          <LoadState view={view} failed={{ text: '' }} onRetry={retry} />
        )
      ) : (
        <div className="set-qr">
          <canvas
            ref={canvasRef}
            data-testid="link-device-qr-canvas"
            data-pairing-nonce={data.nonce}
            aria-label="Link-a-device pairing QR code"
            role="img"
          />
          {renderError ? (
            <p className="set-error" data-testid="link-device-render-error">
              QR render failed: {renderError}
            </p>
          ) : null}
          {payload ? (
            <button
              type="button"
              className="btn"
              data-testid="link-device-copy"
              onClick={copy.copy}
            >
              {copy.state === 'copied' ? 'Copied' : 'Copy code'}
            </button>
          ) : null}
          {copy.state === 'failed' ? (
            <p className="set-error" role="alert" data-testid="link-device-copy-failed">
              {COPY_FAILED}
            </p>
          ) : null}
        </div>
      )}
      {close}
    </div>
  );
}
