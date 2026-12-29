// Preload — bridges main-process Electron capabilities to the renderer
// (the web SPA) over the contextIsolation boundary. Group 19.
//
// What we expose:
//   - patch.notify({ title, body, chatId?, priority?, actions? }) → main shows a native toast
//   - patch.onNotificationSend(cb)            → main asks the renderer to actually
//                                               send a Reply/Approve/Deny/question answer
//   - patch.notificationSendResult(id, ok)    → the renderer's answer back
//   - patch.checkForUpdateNow()               → a deploy landed: check the feed now
//   - patch.installUpdate()                   → the user pressed Restart
//   - patch.onNavigate(cb)                    → main asks the renderer to navigate
//   - patch.onStartVoiceNote(cb)              → ⌃Space global hotkey hit
//   - patch.copyImagePng(png)                 → native clipboard image write
//   - patch.getDesktopEvents()                → test/inspection hook
//   - patch.localHost.status()/install()    → the host on this Mac
//   - patch.localStt.*                      → Parakeet dictation run in this app
//   - patch.localTts.*                      → Kokoro speech run in this app
//   - patch.check                             → the device check: its key kind, whether it
//                                               can run, and a signature after the system's
//                                               own window (spec/10 § Device check)
//   - patch.overlayTitleBar                   → this platform's windows have no
//                                               native title bar (spec/05
//                                               § Window chrome)
//
// NO FALLBACK: bridge methods throw if invoked outside Electron.

import { contextBridge, ipcRenderer, webUtils } from 'electron';

/**
 * Mirrors packages/wire's `NotifyActions` shape. Not imported from
 * `@patch/wire`: this preload runs in a SANDBOXED renderer (see
 * `overlayTitleBar`'s own comment below on why a relative/package require
 * throws there and takes the whole bridge down with it), so every type here
 * is self-contained.
 */
interface NotifyActionsPayload {
  kind: 'message' | 'permission' | 'question';
  requestId?: string;
  questionText?: string;
  options?: string[];
  quickReplies?: string[];
  restrictedReplies?: string[];
}

interface NotifyPayload {
  title: string;
  body: string;
  chatId?: string;
  /** `kind: 'ask'`: the decision card the click opens in the chat. */
  cardId?: string;
  /** `kind: 'host-health'`: the host the click opens in Settings → Hosts. */
  hostId?: string;
  priority?: 'silent' | 'normal' | 'urgent';
  /** spec/09 § Batch check-in — `'batch'` means the click lands on the batch
   *  view, not a chat (`chatId` is a reserved non-chat sentinel on that one). */
  kind?: 'message' | 'call' | 'batch' | 'ask' | 'sign-in' | 'host-health' | 'signin-request';
  actions?: NotifyActionsPayload;
}

/** What main asks the renderer to actually send (spec/09 § Notification actions). */
interface NotificationSendPayload {
  requestId: string;
  chatId: string;
  intent:
    | { kind: 'reply'; text: string; restricted?: true }
    | { kind: 'permission'; requestId: string; decision: 'approve' | 'deny' }
    | { kind: 'question_answer'; requestId: string; questionText: string; answer: string }
    | { kind: 'ignore' };
}

// This computer's fixed identity and name, stated by the page on every connect.
// A failure is carried to the page (which fails loudly): a throw here would
// take the whole bridge down.
const deviceIdentity = ipcRenderer.sendSync('patch:device-identity') as
  | { deviceId: string; deviceName: string }
  | { error: string };

// The server this window's data comes from, when the page itself is served from this app's own
// screens (spec/05 § Desktop web bundle): empty when the page is on the server's own address.
const serverOrigin = ipcRenderer.sendSync('patch:server-origin') as string;
const serverAddress = ipcRenderer.sendSync('patch:server-address') as string;

const shellVersion = ipcRenderer.sendSync('patch:shell-version') as string;

// The sign-in, for a page served from this app's own screens: main keeps the credential and the
// device key, and the page's storage holds neither (spec/10 § On the desktop).
function signIn() {
  const ask = (): string | null => ipcRenderer.sendSync('patch:credential') as string | null;
  let credential = ask();
  ipcRenderer.on('patch:credential:changed', () => (credential = ask()));
  return {
    credential: () => credential,
    save(next: string | null): void {
      credential = next;
      ipcRenderer.send('patch:credential:save', next);
    },
    // Another window saved one, or signed out.
    onChange(cb: () => void): () => void {
      const handler = (): void => cb();
      ipcRenderer.on('patch:credential:changed', handler);
      return () => ipcRenderer.removeListener('patch:credential:changed', handler);
    },
    devicePublicKey: ipcRenderer.sendSync('patch:device-key') as string,
    sign: (message: string) =>
      ipcRenderer.sendSync('patch:device-key:sign', message) as string | null,
  };
}

contextBridge.exposeInMainWorld('patch', {
  deviceIdentity,
  shellVersion,
  ...(serverOrigin ? { serverOrigin, serverAddress, signIn: signIn() } : {}),
  // The device check (spec/10 § Device check). `status` never asks the person; `sign` shows the
  // system's own window, resolves 'cancelled' if it was closed, and rejects on a real error.
  check: {
    // Which key signs: the platform's own, as main's check module has it.
    kind: process.platform === 'darwin' ? 'p256' : 'ed25519',
    status(): Promise<'ready' | 'locked' | 'unsupported' | 'no-policy'> {
      return ipcRenderer.invoke('patch:check:status') as Promise<
        'ready' | 'locked' | 'unsupported' | 'no-policy'
      >;
    },
    sign(
      message: string,
      what: string,
    ): Promise<{ signature: string; publicKey: string } | 'cancelled'> {
      return ipcRenderer.invoke('patch:check:sign', message, what) as Promise<
        { signature: string; publicKey: string } | 'cancelled'
      >;
    },
  },
  // The server refused this page's screens as too old: fetch the server's, run them and reload.
  // Resolves 'applied' (the window is reloading) or 'current' (there is nothing newer to run).
  async updateWebBundle(): Promise<'applied' | 'current'> {
    return (await ipcRenderer.invoke('patch:web-bundle:update')) as 'applied' | 'current';
  },
  // A call's microphone, output and audio processing, into the desktop log (ui.log).
  logCallAudio(detail: string): void {
    ipcRenderer.send('patch:call-audio', detail);
  },
  // Report a problem (spec/21): save the zip into Downloads; resolves with its path.
  async saveDownload(name: string, bytes: Uint8Array): Promise<string> {
    return (await ipcRenderer.invoke('patch:download:save', name, bytes)) as string;
  },
  // This computer's OS as a report names it. Duplicated from downloads-save.ts's
  // systemVersionLabel for the same reason as overlayTitleBar below: a sandboxed
  // preload cannot require a relative module.
  systemVersion: `${
    process.platform === 'darwin'
      ? 'macOS'
      : process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'linux'
          ? 'Linux'
          : process.platform
  } ${process.getSystemVersion()}`,
  // The desktop log since `sinceMs` (ui.log), for `patch logs pull`.
  async readUiLog(sinceMs: number): Promise<string> {
    return (await ipcRenderer.invoke('patch:ui-log:read', sinceMs)) as string;
  },
  // The real path of a File the person dropped onto the window (a dropped
  // folder arrives as a File too). The renderer cannot read a path off a File
  // itself; only Electron's webUtils can. Synchronous so a drop handler can
  // use it before the event's data goes away.
  pathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },
  // Whether the shell hid the title bar on this platform's document windows,
  // in which case the SPA has to keep its top-left clear of the traffic lights
  // and provide its own drag region. A plain value, not IPC: the renderer
  // needs it on the first paint, and an awaited answer would land a frame late
  // as a visible jump. Platform is fixed for the process, so the preload knows
  // it outright. The renderer still excludes the frameless popover windows
  // itself — see `lib/windowChrome.ts`; the preload cannot tell which window
  // it was injected into.
  //
  // The rule is DUPLICATED from `window-chrome.ts`'s overlayTitleBarSupported()
  // rather than imported, and must stay that way: this preload runs in a
  // SANDBOXED renderer, where `require` is a polyfill that resolves `electron`
  // and a few Node builtins and nothing else. A relative require throws there,
  // and the throw takes the WHOLE bridge down with it — `window.patch` is never
  // exposed at all, so native notifications, the voice hotkeys, "open in new
  // window" and the updater panel die together, silently. `window-chrome.test.ts`
  // is what keeps the two copies in agreement.
  overlayTitleBar: process.platform === 'darwin',
  // spec/02 § Browser — In the Patch app. The agent's tabs, when the host on
  // this host keeps them in this app: a large view shows the tab itself at
  // its own place in the window instead of a picture of it.
  agentBrowser: {
    owns(targetId: string): Promise<boolean> {
      return ipcRenderer.invoke('patch:agent-browser:owns', targetId) as Promise<boolean>;
    },
    show(targetId: string, rect: { x: number; y: number; width: number; height: number }): void {
      ipcRenderer.send('patch:agent-browser:show', { targetId, rect });
    },
    hide(targetId: string): void {
      ipcRenderer.send('patch:agent-browser:hide', { targetId });
    },
    onInput(cb: (e: { targetId: string }) => void): () => void {
      const handler = (_: unknown, payload: { targetId: string }): void => cb(payload);
      ipcRenderer.on('patch:agent-browser:input', handler);
      return () => ipcRenderer.removeListener('patch:agent-browser:input', handler);
    },
  },
  // Settings → Notifications master switch; main owns it so the tray menu can flip it too.
  notificationsOff(): Promise<boolean> {
    return ipcRenderer.invoke('patch:notifications-off:get') as Promise<boolean>;
  },
  setNotificationsOff(off: boolean): Promise<void> {
    return ipcRenderer.invoke('patch:notifications-off:set', off) as Promise<void>;
  },
  onNotificationsOffChange(cb: (off: boolean) => void): () => void {
    const handler = (_: unknown, off: boolean): void => cb(off);
    ipcRenderer.on('patch:notifications-off:changed', handler);
    return () => ipcRenderer.removeListener('patch:notifications-off:changed', handler);
  },
  notify(payload: NotifyPayload): void {
    ipcRenderer.send('patch:notify', payload);
  },
  // spec/09 § Notification actions — main decided a Reply/Approve/Deny/
  // option/quickReply tap means something and asks the renderer (which owns
  // the live WS + guaranteed-delivery trackers) to actually send it.
  onNotificationSend(cb: (payload: NotificationSendPayload) => void): () => void {
    const handler = (_: unknown, payload: NotificationSendPayload): void => cb(payload);
    ipcRenderer.on('patch:notification-send', handler);
    return () => ipcRenderer.removeListener('patch:notification-send', handler);
  },
  notificationSendResult(requestId: string, ok: boolean): void {
    ipcRenderer.send('patch:notification-send-result', { requestId, ok });
  },
  // spec/16 § Timers and alarms — every live timer goes to main, which rings a
  // ringing one natively while the window is hidden; its Stop comes back here.
  timersChanged(timers: unknown[]): void {
    ipcRenderer.send('patch:timers', timers);
  },
  onTimerStop(cb: (e: { timerId: string }) => void): () => void {
    const handler = (_: unknown, payload: { timerId: string }): void => cb(payload);
    ipcRenderer.on('patch:timer-stop', handler);
    return () => ipcRenderer.removeListener('patch:timer-stop', handler);
  },
  onNavigate(cb: (e: { path: string }) => void): () => void {
    const handler = (_: unknown, payload: { path: string }): void => cb(payload);
    ipcRenderer.on('patch:navigate', handler);
    return () => ipcRenderer.removeListener('patch:navigate', handler);
  },
  onStartVoiceNote(cb: (e: { thread: string }) => void): () => void {
    const handler = (_: unknown, payload: { thread: string }): void => cb(payload);
    ipcRenderer.on('patch:start-voice-note', handler);
    return () => ipcRenderer.removeListener('patch:start-voice-note', handler);
  },
  onStartVoiceCall(cb: (e: { thread: string }) => void): () => void {
    const handler = (_: unknown, payload: { thread: string }): void => cb(payload);
    ipcRenderer.on('patch:start-voice-call', handler);
    return () => ipcRenderer.removeListener('patch:start-voice-call', handler);
  },
  // Meeting mode: the native audio helper's system audio (16 kHz mono PCM16),
  // and the shell noticing a call app open/close the mic.
  async startSystemAudio(): Promise<void> {
    await ipcRenderer.invoke('patch:system-audio:start');
  },
  stopSystemAudio(): void {
    ipcRenderer.send('patch:system-audio:stop');
  },
  /** Where meeting mode's macOS permissions stand; null off macOS. */
  getMeetingPermissions(): Promise<Record<
    'microphone' | 'callAudio' | 'accessibility',
    'granted' | 'missing' | 'unknown'
  > | null> {
    return ipcRenderer.invoke('patch:meeting-permissions');
  },
  /** Ask macOS for one of them; rejects with the helper's message when call audio is refused. */
  requestMeetingPermission(
    kind: 'microphone' | 'callAudio' | 'accessibility',
  ): Promise<'granted' | 'missing' | 'unknown'> {
    return ipcRenderer.invoke('patch:meeting-permission:request', kind);
  },
  onSystemAudio(cb: (pcm: Uint8Array) => void): () => void {
    const handler = (_: unknown, pcm: Uint8Array): void => cb(pcm);
    ipcRenderer.on('patch:system-audio', handler);
    return () => ipcRenderer.removeListener('patch:system-audio', handler);
  },
  onSystemAudioFailed(cb: (e: { message: string }) => void): () => void {
    const handler = (_: unknown, payload: { message: string }): void => cb(payload);
    ipcRenderer.on('patch:system-audio-failed', handler);
    return () => ipcRenderer.removeListener('patch:system-audio-failed', handler);
  },
  /** Opt-in raw recording: one PCM16 chunk of a lane, then `end` to close the files. */
  recordMeetingChunk(lane: string, pcm: Uint8Array): void {
    ipcRenderer.send('patch:meeting-recording:chunk', lane, pcm);
  },
  endMeetingRecording(): Promise<string | null> {
    return ipcRenderer.invoke('patch:meeting-recording:end');
  },
  startMeetingSpeakers(): void {
    ipcRenderer.send('patch:meeting-speakers:start');
  },
  stopMeetingSpeakers(): void {
    ipcRenderer.send('patch:meeting-speakers:stop');
  },
  onMeetingSpeakers(cb: (e: { participants: string[]; speaking: string[] }) => void): () => void {
    const handler = (_: unknown, payload: { participants: string[]; speaking: string[] }): void =>
      cb(payload);
    ipcRenderer.on('patch:meeting-speakers', handler);
    return () => ipcRenderer.removeListener('patch:meeting-speakers', handler);
  },
  onMeetingSpeakersFailed(cb: (e: { message: string }) => void): () => void {
    const handler = (_: unknown, payload: { message: string }): void => cb(payload);
    ipcRenderer.on('patch:meeting-speakers-failed', handler);
    return () => ipcRenderer.removeListener('patch:meeting-speakers-failed', handler);
  },
  onMeetingSignal(cb: (e: { phase: 'started' | 'ended'; app: string }) => void): () => void {
    const handler = (_: unknown, payload: { phase: 'started' | 'ended'; app: string }): void =>
      cb(payload);
    ipcRenderer.on('patch:meeting-signal', handler);
    return () => ipcRenderer.removeListener('patch:meeting-signal', handler);
  },
  async getMeetingDetection(): Promise<{ off: boolean; message: string | null }> {
    return await ipcRenderer.invoke('patch:meeting-detection:get-state');
  },
  onMeetingDetection(cb: (e: { off: boolean; message: string | null }) => void): () => void {
    const handler = (_: unknown, payload: { off: boolean; message: string | null }): void =>
      cb(payload);
    ipcRenderer.on('patch:meeting-detection', handler);
    return () => ipcRenderer.removeListener('patch:meeting-detection', handler);
  },
  // spec/14 ## Manager incoming-call UX: ask main to raise the main window to
  // the foreground (renderer window.focus() can't foreground a backgrounded
  // Electron window on macOS).
  requestRaise(): void {
    ipcRenderer.send('patch:request-raise');
  },
  // Whether any agent is working right now; main turns the tray icon orange.
  setAgentWorking(working: boolean): void {
    ipcRenderer.send('patch:agent-working', working);
  },
  // The call this window holds, for the menu bar: its state and chat, or null.
  setCall(call: { label: string; chat: string } | null): void {
    ipcRenderer.send('patch:call', call);
  },
  // The menu bar's End call, for the call this window holds.
  onEndCall(cb: () => void): () => void {
    const handler = (): void => cb();
    ipcRenderer.on('patch:end-call', handler);
    return () => ipcRenderer.removeListener('patch:end-call', handler);
  },
  // spec/05 ## Menu-bar surface: the tray popover's show/hide, sent from main
  // because Electron's `BrowserWindow.hide()` does NOT fire the renderer's
  // `visibilitychange`. The menu-bar surface uses this to start/stop its
  // surface.heartbeat so it beats only while the dropdown is open.
  onMenubarVisibility(cb: (e: { visible: boolean }) => void): () => void {
    const handler = (_: unknown, payload: { visible: boolean }): void => cb(payload);
    ipcRenderer.on('patch:menubar-visibility', handler);
    return () => ipcRenderer.removeListener('patch:menubar-visibility', handler);
  },
  // spec/14 § Links and web tabs: this shell can embed a page as a tab (an Electron
  // <webview>), so the renderer opens external links as tabs itself.
  webTabs: true,
  // Main asking for a web tab: the right-click "Open Link in Patch", and a popup from inside one.
  onOpenWebTab(cb: (url: string) => void): () => void {
    const handler = (_: unknown, url: string): void => cb(url);
    ipcRenderer.on('patch:open-web-tab', handler);
    return () => ipcRenderer.removeListener('patch:open-web-tab', handler);
  },
  // The chat this window has open, for the front-chat file (front-chat.ts).
  reportOpenChat(chat: {
    chatId: string | null;
    name: string | null;
    folder: string | null;
  }): void {
    ipcRenderer.send('patch:open-chat', chat);
  },
  async copyImagePng(png: Uint8Array): Promise<void> {
    await ipcRenderer.invoke('patch:copy-image', png);
  },
  async openPath(path: string, mode: 'file' | 'folder'): Promise<void> {
    await ipcRenderer.invoke('patch:open-path', { path, mode });
  },
  async getDesktopEvents(): Promise<unknown[]> {
    return (await ipcRenderer.invoke('patch:get-events')) as unknown[];
  },
  // spec/11 § Version reporting — the desktop half of the "Version & updates"
  // panel. The renderer can't reach electron-updater (main-process only), so it
  // reads state, triggers a check, and subscribes to changes over IPC.
  // spec/09 § Presence heuristic — milliseconds since the last keyboard or
  // mouse input anywhere on this host, not just in Patch, and `away` while
  // the screen is locked or the host is asleep.
  async getSystemPresence(): Promise<{ idleMs: number; away?: 'locked' | 'asleep' }> {
    return (await ipcRenderer.invoke('patch:system-presence')) as {
      idleMs: number;
      away?: 'locked' | 'asleep';
    };
  },
  // Fires when `away` may have changed (lock, unlock, sleep, wake).
  onSystemAwayChange(cb: () => void): () => void {
    const handler = (): void => cb();
    ipcRenderer.on('patch:system-away-changed', handler);
    return () => ipcRenderer.removeListener('patch:system-away-changed', handler);
  },
  // The welcome page asks for notifications where it explains why (macOS only:
  // it is the only platform with a prompt to show).
  ...(process.platform === 'darwin'
    ? {
        askNotifications(): Promise<void> {
          return ipcRenderer.invoke('patch:notifications:ask');
        },
        notificationsAsked(): Promise<boolean> {
          return ipcRenderer.invoke('patch:notifications:asked');
        },
      }
    : {}),
  // spec/05 § Keep running — whether the OS starts Patch at login.
  openAtLogin: {
    get(): Promise<unknown> {
      return ipcRenderer.invoke('patch:open-at-login:get');
    },
    set(on: boolean): Promise<unknown> {
      return ipcRenderer.invoke('patch:open-at-login:set', on);
    },
  },
  // spec/02 § Desktop app and the local host.
  localHost: {
    status(): Promise<{ installed: boolean; hostId: string | null }> {
      return ipcRenderer.invoke('patch:local-host:status') as Promise<{
        installed: boolean;
        hostId: string | null;
      }>;
    },
    restart(): Promise<void> {
      return ipcRenderer.invoke('patch:local-host:restart');
    },
    responding(): Promise<boolean> {
      return ipcRenderer.invoke('patch:host-responding:get') as Promise<boolean>;
    },
    onRespondingChange(cb: (responding: boolean) => void): () => void {
      const handler = (_: unknown, responding: boolean): void => cb(responding);
      ipcRenderer.on('patch:host-responding:changed', handler);
      return () => ipcRenderer.removeListener('patch:host-responding:changed', handler);
    },
    defaultName(): Promise<string> {
      return ipcRenderer.invoke('patch:local-host:default-name') as Promise<string>;
    },
    install(
      code: string,
      name?: string,
    ): Promise<{ ok: boolean; exitCode: number | null; output: string }> {
      return ipcRenderer.invoke('patch:local-host:install', { code, name }) as Promise<{
        ok: boolean;
        exitCode: number | null;
        output: string;
      }>;
    },
  },
  // spec/07 § Dictation engines (`local`): Parakeet run in this app, on this
  // computer. The models are this app's own copy, downloaded on demand.
  localStt: {
    status(): Promise<{ installed: boolean; missing: string[]; downloadBytes: number }> {
      return ipcRenderer.invoke('patch:local-stt:status') as Promise<{
        installed: boolean;
        missing: string[];
        downloadBytes: number;
      }>;
    },
    download(onProgress: (p: { received: number; total: number }) => void): Promise<void> {
      const handler = (_e: unknown, p: { received: number; total: number }): void => onProgress(p);
      ipcRenderer.on('patch:local-stt:progress', handler);
      return (ipcRenderer.invoke('patch:local-stt:download') as Promise<void>).finally(() =>
        ipcRenderer.removeListener('patch:local-stt:progress', handler),
      );
    },
    // Rejects, naming what is missing, when the models are not downloaded.
    start(
      onEvent: (ev: { type: 'partial'; text: string } | { type: 'error'; message: string }) => void,
    ): Promise<() => void> {
      const handler = (
        _e: unknown,
        ev: { type: 'partial'; text: string } | { type: 'error'; message: string },
      ): void => onEvent(ev);
      // Listening before the start is asked, so no early event is missed.
      ipcRenderer.on('patch:local-stt:event', handler);
      const stop = (): void => {
        ipcRenderer.removeListener('patch:local-stt:event', handler);
      };
      return (ipcRenderer.invoke('patch:local-stt:start') as Promise<void>).then(
        () => stop,
        (err: unknown) => {
          stop();
          throw err;
        },
      );
    },
    push(pcm: Int16Array): void {
      ipcRenderer.send('patch:local-stt:pcm', pcm);
    },
    finish(): Promise<string> {
      return ipcRenderer.invoke('patch:local-stt:finish') as Promise<string>;
    },
    cancel(): void {
      ipcRenderer.send('patch:local-stt:cancel');
    },
    // A direct call's speech to text: one utterance read once (spec/07 § Direct calls).
    read(pcm: Int16Array): Promise<string> {
      return ipcRenderer.invoke('patch:local-stt:read', pcm) as Promise<string>;
    },
  },
  // spec/07 § Direct calls: Kokoro run in this app, on this computer, from its
  // own copy of the model, downloaded on demand.
  localTts: {
    status(): Promise<{
      installed: boolean;
      missing: string[];
      downloadBytes: number;
      voices: string[];
      model: string;
    }> {
      return ipcRenderer.invoke('patch:local-tts:status') as Promise<{
        installed: boolean;
        missing: string[];
        downloadBytes: number;
        voices: string[];
        model: string;
      }>;
    },
    download(onProgress: (p: { received: number; total: number }) => void): Promise<void> {
      const handler = (_e: unknown, p: { received: number; total: number }): void => onProgress(p);
      ipcRenderer.on('patch:local-tts:progress', handler);
      return (ipcRenderer.invoke('patch:local-tts:download') as Promise<void>).finally(() =>
        ipcRenderer.removeListener('patch:local-tts:progress', handler),
      );
    },
    // 24 kHz mono PCM16. Rejects naming what is missing when not downloaded.
    speak(text: string, voice: string, speed: number): Promise<Int16Array> {
      return ipcRenderer.invoke('patch:local-tts:speak', text, voice, speed) as Promise<Int16Array>;
    },
  },
  async getUpdaterState(): Promise<unknown> {
    return await ipcRenderer.invoke('patch:updater:get-state');
  },
  async checkForUpdates(): Promise<unknown> {
    return await ipcRenderer.invoke('patch:updater:check');
  },
  // A deploy landed: check the feed now.
  checkForUpdateNow(): void {
    ipcRenderer.send('patch:updater:check-now');
  },
  // Since when this page has been behind the server's web bundle, or null once it is current.
  pageStale(since: string | null): void {
    ipcRenderer.send('patch:updater:page-stale', since);
  },
  // The user pressed Restart (banner or version panel): quit, swap the bundle,
  // relaunch. The only path that ends the process for an update.
  installUpdate(): void {
    ipcRenderer.send('patch:updater:install');
  },
  // What the update banner said (or that it cleared), for the updater log.
  logUpdateBanner(shown: boolean, text: string): void {
    ipcRenderer.send('patch:updater:log-banner', { shown, text });
  },
  onUpdaterState(cb: (state: unknown) => void): () => void {
    const handler = (_: unknown, state: unknown): void => cb(state);
    ipcRenderer.on('patch:updater-state', handler);
    return () => ipcRenderer.removeListener('patch:updater-state', handler);
  },
  // spec/14 § New windows — open an in-app SPA route in a brand new,
  // independent Electron window rather than navigating this one. `size` is
  // the caller's opening size (the detached sidebar asks for a sidebar's
  // width); omitted, main opens its ordinary window.
  openWindow(path: string, size?: { width: number; height: number }): void {
    ipcRenderer.send('patch:window:open', { path, size });
  },
});

export {};
