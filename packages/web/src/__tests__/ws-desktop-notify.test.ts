// ws.ts dispatch: a `notify` frame on the desktop channel becomes a native OS
// toast (spec/09 § Chat completion + § `### desktop`).
//
// This is the renderer half of the desktop channel. The server fans the frame
// out to every connected `desktop` surface, but only Electron's main process
// can raise a real Notification — so the SPA hands it to the preload bridge.
// Without this dispatch arm the whole desktop channel is dead on arrival, which
// is what these tests pin down.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PatchWs } from '../api/ws.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { __setLastPageInputAt, RECENT_INPUT_MS } from '../lib/inputPresence.js';
import type { PatchDesktopBridge } from '../lib/desktopBridge.js';

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 1;
  url: string;
  sent: string[] = [];
  listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
  constructor(url: string) {
    this.url = url;
    FakeWS.instances.push(this);
    queueMicrotask(() => this.emit('open', {}));
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }
  addEventListener(name: string, cb: (e: MessageEvent) => void): void {
    (this.listeners[name] ??= []).push(cb);
  }
  removeEventListener(): void {}
  emit(name: string, data: unknown): void {
    for (const cb of this.listeners[name] ?? []) cb(data as MessageEvent);
  }
  receive(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

function notifyFrame(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'notify',
    chatId: 'c1',
    channel: 'desktop',
    message: 'bed planner finished: planted the beds',
    ...over,
  };
}

/** Deliver a frame and let the notification decide (it reads this computer's input asynchronously). */
async function receive(fake: FakeWS, payload: unknown): Promise<void> {
  fake.receive(payload);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Open a socket and hand back the fake the SPA is listening on. */
async function connect(): Promise<{ fake: FakeWS; close: () => void }> {
  const ws = new PatchWs('ws://test/ws');
  ws.connect();
  await Promise.resolve();
  return { fake: FakeWS.instances[0]!, close: () => ws.close() };
}

describe('ws desktop notify → native toast', () => {
  let notify: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    FakeWS.instances = [];
    (globalThis as unknown as { WebSocket: typeof FakeWS }).WebSocket = FakeWS;
    notify = vi.fn();
  });

  afterEach(() => {
    delete (window as unknown as { patch?: PatchDesktopBridge }).patch;
    vi.unstubAllGlobals();
  });

  /** Install an Electron preload bridge on the window, as the shell does. */
  function installBridge(bridge: Partial<PatchDesktopBridge> = { notify }): void {
    (window as unknown as { patch?: PatchDesktopBridge }).patch = bridge as PatchDesktopBridge;
  }

  it('shows the toast with the message and chat it came from', async () => {
    installBridge();
    const { fake, close } = await connect();
    await receive(fake, notifyFrame());
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      title: 'Patch',
      body: 'bed planner finished: planted the beds',
      chatId: 'c1',
    });
    close();
  });

  // spec/09 § Reaching the user — the shell picks the toast's sound from it.
  it('hands the rung to the shell so an urgent toast can sound urgent', async () => {
    installBridge();
    const { fake, close } = await connect();
    await receive(fake, notifyFrame({ priority: 'urgent' }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ priority: 'urgent' }));
    close();
  });

  it('strips markdown before it reaches the native toast (the OS renders it verbatim)', async () => {
    installBridge();
    const { fake, close } = await connect();
    await receive(fake, notifyFrame({ message: '**Build finished** — see `deploy/logs`' }));
    expect(notify).toHaveBeenCalledWith({
      title: 'Patch',
      body: 'Build finished — see deploy/logs',
      chatId: 'c1',
    });
    close();
  });

  // spec/09 § Notification actions.
  it('hands actions through to the shell so it can show Reply/Approve-Deny/options', async () => {
    installBridge();
    const { fake, close } = await connect();
    await receive(fake, notifyFrame({ actions: { kind: 'permission', requestId: 'r1' } }));
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ actions: { kind: 'permission', requestId: 'r1' } }),
    );
    close();
  });

  it('omits actions from the toast payload when the frame carries none', async () => {
    installBridge();
    const { fake, close } = await connect();
    await receive(fake, notifyFrame());
    expect(notify).toHaveBeenCalledWith(
      expect.not.objectContaining({ actions: expect.anything() }),
    );
    close();
  });

  describe('the user in the chat', () => {
    let hasFocus: ReturnType<typeof vi.spyOn>;
    let visibility: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      useLayoutStore.getState().showChat('c1');
      hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      __setLastPageInputAt(Date.now());
    });

    afterEach(() => {
      hasFocus.mockRestore();
      visibility.mockRestore();
    });

    it.each([['silent'], ['normal'], [undefined]])(
      'drops a %s notification while the window has focus and shows the chat',
      async (priority) => {
        installBridge();
        const { fake, close } = await connect();
        await receive(fake, notifyFrame({ priority }));
        expect(notify).not.toHaveBeenCalled();
        close();
      },
    );

    it('shows an urgent notification all the same', async () => {
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame({ priority: 'urgent' }));
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when the window does not have focus', async () => {
      hasFocus.mockReturnValue(false);
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when the window is hidden or minimised, even if it still reports focus', async () => {
      visibility.mockReturnValue('hidden');
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when there has been no input on this computer for a while', async () => {
      __setLastPageInputAt(Date.now() - RECENT_INPUT_MS - 1000);
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when the computer is locked or asleep', async () => {
      installBridge({
        notify,
        getSystemPresence: async () => ({ idleMs: 0, away: 'locked' }),
      });
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when the chat is visible in a pane the user is not working in', async () => {
      const layout = useLayoutStore.getState();
      layout.splitActivePane(layout.activePaneId, 'right');
      useLayoutStore.getState().openTab({ kind: 'chat', chatId: 'c2' }, { placement: 'tab' });
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });

    it('shows it when the chat is not the one showing', async () => {
      installBridge();
      const { fake, close } = await connect();
      await receive(fake, notifyFrame({ chatId: 'c2' }));
      expect(notify).toHaveBeenCalledTimes(1);
      close();
    });
  });

  describe('plain browser (no desktop bridge)', () => {
    let created: { title: string; options: NotificationOptions }[];

    function stubNotification(permission: NotificationPermission): void {
      created = [];
      class FakeNotification {
        static permission = permission;
        onclick: (() => void) | null = null;
        constructor(title: string, options: NotificationOptions) {
          created.push({ title, options });
        }
        close(): void {}
      }
      vi.stubGlobal('Notification', FakeNotification);
    }

    it('raises a web Notification when permission is granted', async () => {
      stubNotification('granted');
      const { fake, close } = await connect();
      await receive(fake, notifyFrame({ message: '**done**' }));
      expect(created).toEqual([
        { title: 'Patch', options: { body: 'done', tag: 'c1', silent: false } },
      ]);
      expect(notify).not.toHaveBeenCalled();
      close();
    });

    it('raises nothing, and reports nothing, while the master switch is off', async () => {
      stubNotification('granted');
      localStorage.setItem('patch.notifications.off', '1');
      try {
        useUiStore.setState({ errors: [] } as never);
        const { fake, close } = await connect();
        await receive(fake, notifyFrame());
        expect(created).toHaveLength(0);
        expect(useUiStore.getState().errors).toHaveLength(0);
        close();
      } finally {
        localStorage.removeItem('patch.notifications.off');
      }
    });

    it('reports an error instead of staying silent when permission is not granted', async () => {
      stubNotification('default');
      useUiStore.setState({ errors: [] } as never);
      const { fake, close } = await connect();
      await receive(fake, notifyFrame());
      expect(created).toHaveLength(0);
      expect(JSON.stringify(useUiStore.getState())).toContain('browser notifications are default');
      close();
    });
  });

  it('does nothing on an older shell whose bridge predates notify', async () => {
    // The shell OTAs separately from the web bundle, so a build without the
    // handler will be running against a server that already sends the frame.
    installBridge({ openChat: vi.fn() });
    const { fake, close } = await connect();
    await expect(receive(fake, notifyFrame())).resolves.toBeUndefined();
    close();
  });

  it('leaves the other notify channels to their own transports', async () => {
    installBridge();
    const { fake, close } = await connect();
    for (const channel of ['push', 'speakers']) {
      await receive(fake, notifyFrame({ channel }));
    }
    expect(notify).not.toHaveBeenCalled();
    close();
  });
});
