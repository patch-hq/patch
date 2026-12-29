// Entry point. Mounts the SPA at /app/.
//
// Boot sequence:
//   1. honour DEV-only `?credential=<jwt>` query param.
//   2. if no credential present, render the PairingScreen — never silently
//      render a stub (NO FALLBACK per portfolio convention).
//   3. otherwise mount AppShell which opens the WS and hydrates from REST.

import './clientPlatform.js';
import { StrictMode, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from './lib/queryClient.js';
import { AppShell } from './AppShell.js';
import { SettingsGate } from './components/SettingsGate.js';
import { AppErrorBoundary } from './components/AppErrorBoundary.js';
import { PairingScreen } from './components/PairingScreen.js';
import {
  loadCredential,
  maybeAcceptDevCredential,
  takeHandedCredential,
} from './lib/credential.js';
import { pairCredential, recordOwner, watchOtherTabs } from './lib/accountData.js';
import { flushFilesOnLeave } from './files/flushOnLeave.js';
import { markUnsavedFiles } from './files/unsavedMarks.js';
import { initWindowChrome } from './lib/windowChrome.js';
import { bootLayout } from './layout/boot.js';
import { APP_BASE } from './layout/url.js';
import { warmCallSounds } from './lib/callSound.js';
import { warmMicDevices } from './lib/micCapture.js';
import './index.css';

const queryClient = createQueryClient();

import { clearRejectedReason, endRejectedSession, rejectedReason } from './lib/rejectedSession.js';

function Boot(): JSX.Element {
  const [credential, setCredential] = useState<string | null>(loadCredential);
  // Why the credential went away, so the sign-in screen can say so rather than
  // appearing for no reason mid-session. It survives the reload that ends the session.
  const [reason, setReason] = useState<string | null>(rejectedReason);

  // A credential the server REJECTS is worse than no credential: the gate below
  // only asks whether one is present, so a stale one rendered the whole app and
  // then failed every request, blinking the error bar with no way back to
  // sign-in. Drop it the moment the server says no.
  useEffect(() => watchOtherTabs(), []);

  useEffect(() => {
    const onRejected = (e: Event): void => {
      const why = (e as CustomEvent<string>).detail ?? 'unauthenticated';
      // The app leaves the screen at once; the account's copies go, and the page reloads clean.
      setCredential(null);
      setReason(why);
      void endRejectedSession(why);
    };
    window.addEventListener('patch:credential-rejected', onRejected);
    return () => window.removeEventListener('patch:credential-rejected', onRejected);
  }, []);

  if (!credential) {
    return (
      <PairingScreen
        {...(reason !== null ? { rejectedReason: reason } : {})}
        onPaired={() => {
          clearRejectedReason();
          setReason(null);
          setCredential(loadCredential());
        }}
      />
    );
  }
  return (
    <SettingsGate>
      <AppShell />
    </SettingsGate>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

// spec/05 § Window chrome — before the first render, so a window whose title
// bar the shell hid paints its traffic-light inset immediately instead of
// jumping one frame in. No-op in a browser (no shell, so no chrome to offset).
initWindowChrome();
flushFilesOnLeave();
markUnsavedFiles();

// Render the call sounds now, so the first press of a call button has one ready
// to start in its own task.
warmCallSounds().catch((e: unknown) =>
  console.error(`call sounds could not be warmed: ${String(e)}`),
);

// Enumerate the audio inputs now: it opens no microphone, and it brings the
// browser's audio-device service up, so the first press of a mic button does
// not pay for that (about 1 s on the first open, 0.15 s after).
warmMicDevices().catch((e: unknown) =>
  console.error(`microphone devices could not be warmed: ${String(e)}`),
);

function draw(screen: JSX.Element): void {
  createRoot(root as HTMLElement).render(
    <StrictMode>
      <AppErrorBoundary resetKey="root">
        <QueryClientProvider client={queryClient}>
          <BrowserRouter basename={APP_BASE}>{screen}</BrowserRouter>
        </QueryClientProvider>
      </AppErrorBoundary>
    </StrictMode>,
  );
}

function StartFailed({ error }: { error: Error }): never {
  throw error;
}

// Whose data this browser holds is settled before anything reads it: a credential handed over by the shell
// for another account leaves the first, and a browser signed in before the owner was kept records it.
async function start(): Promise<void> {
  const handed = await takeHandedCredential();
  if (handed !== null) await pairCredential(handed);
  else maybeAcceptDevCredential();
  recordOwner();
  // The saved layout and the URL are read once, here; after this the layout is the only state. It writes the
  // address, so the dev credential in the address is taken first.
  bootLayout();
}

start().then(
  () => draw(<Boot />),
  (e: Error) => draw(<StartFailed error={e} />),
);
