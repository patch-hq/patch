// Vitest setup — jsdom + jest-dom matchers.
// The outbox keeps queued files in IndexedDB, which jsdom does not have.
import 'fake-indexeddb/auto';
import '../clientPlatform.js';
import { useJobDraftStore } from '../stores/jobDraftStore.js';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, configure } from '@testing-library/react';
import { useComposerDraftStore } from '@patch/client';
import { useComposerAttachmentStore } from '../stores/composerAttachmentStore.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';
import { dropAllLocks, installWebLocksFake } from './webLocksFake.js';

installWebLocksFake();
beforeEach(dropAllLocks);

// Components read server data through react-query; every render gets a provider unless the test supplies its own.
vi.mock('@testing-library/react', async (importOriginal) => {
  const rtl = await importOriginal<typeof import('@testing-library/react')>();
  const { createElement } = await import('react');
  const { QueryClient, QueryClientProvider, useQueryClient } =
    await import('@tanstack/react-query');
  function EnsureQueryClient({ children }: { children?: React.ReactNode }): React.ReactNode {
    const [client] = useState(
      () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    let supplied = true;
    try {
      useQueryClient();
    } catch {
      supplied = false;
    }
    return supplied ? children : createElement(QueryClientProvider, { client }, children);
  }
  return {
    ...rtl,
    render: (ui: React.ReactElement, options?: Parameters<typeof rtl.render>[1]) =>
      rtl.render(ui, {
        ...options,
        wrapper: ({ children }: { children?: React.ReactNode }) =>
          createElement(
            EnsureQueryClient,
            null,
            options?.wrapper ? createElement(options.wrapper, null, children) : children,
          ),
      }),
  };
});

// Every frame the app sends must be one the server's decoder accepts: the check production skips (`encode` is total) runs under test.
vi.mock('@patch/wire', async (importOriginal) => {
  const wire = await importOriginal<typeof import('@patch/wire')>();
  return {
    ...wire,
    encode: (event: Parameters<typeof wire.encode>[0]) => {
      wire.WireEvent.parse(event);
      return wire.encode(event);
    },
  };
});

// Elements show server files through links the server makes. Here the link to a
// path is the path marked `?link=test`, so a test sees what the element was
// handed without every fetch mock having to answer for links.
vi.mock('../../../client/dist/rest/endpoints/media.js', () => ({
  mediaApi: {
    mediaLinks: vi.fn(),
    viewArtifact: vi.fn(),
    actOnArtifact: vi.fn(),
    artifactSends: vi.fn(),
    setArtifactSends: vi.fn(),
  },
}));
beforeEach(async () => {
  // A link kept from the test before would be there at the first render.
  (await import('@patch/client')).clearMediaLinks();
  const { mediaApi } = await import('../../../client/dist/rest/endpoints/media.js');
  vi.mocked(mediaApi.mediaLinks)
    .mockReset()
    .mockImplementation(async (paths) => ({
      links: Object.fromEntries(paths.map((p) => [p, `${p}?link=test`])),
      expiresAt: Date.now() + 24 * 3600 * 1000,
    }));
  vi.mocked(mediaApi.viewArtifact)
    .mockReset()
    .mockImplementation(async (chatId, artifactId) => ({
      url: `/api/chats/${encodeURIComponent(chatId)}/artifact/${encodeURIComponent(artifactId)}?link=write`,
    }));
});

// jsdom has no layout and no ResizeObserver; a row measured here reports every chip as fitting.
globalThis.ResizeObserver = class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

// The call's sounds need browser audio that jsdom does not have. Tests of a call
// run without them; callSound.test.ts unmocks this to test the player itself.
vi.mock('../lib/callSound.js', () => ({
  syncCallSoundLoop: vi.fn(),
  playCallSound: vi.fn(),
}));

// Testing Library gives `waitFor` one second by default, which is a statement
// about how fast the host is rather than about the behaviour under test. On
// a shared box running a queue of agents the render this suite is waiting on
// routinely takes longer than that, and the assertion fails having never been
// wrong. `retry: 2` (vitest.config.ts) was the first answer to this and is not
// enough on its own: at load ~15 on 8 cores every attempt is starved and the
// test loses all three. Widen the budget instead — a real failure still fails,
// it just gets a fair hearing first.
configure({ asyncUtilTimeout: 3_000 });

// jsdom ships no object URLs; the outbox draws queued files from them.
if (typeof URL.createObjectURL !== 'function') {
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
}

// jsdom ships no ResizeObserver. ChatRoute uses one to keep the chat stream
// pinned to the latest message as content height changes. Provide a no-op stub
// so components mount in tests (the layout-driven scroll behaviour itself is
// exercised against the real browser, not jsdom which has no layout engine).
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
}

// jsdom ships no IntersectionObserver and does no layout. The stub behaves as
// a real one does at the start — reports every observed element, as on screen
// unless `startOffScreen` says not — and lets a test move one:
// `intersect(el, false)` is "scrolled out of view".
let startsOffScreen: (el: Element) => boolean = () => false;
/** Test helper: what is out of view when it is first drawn, for this test. */
export function startOffScreen(which: (el: Element) => boolean): void {
  startsOffScreen = which;
}
function placed(el: Element, isIntersecting: boolean): Partial<IntersectionObserverEntry> {
  const box = new DOMRect(0, isIntersecting ? 0 : -100, 10, 10);
  return {
    target: el,
    isIntersecting,
    boundingClientRect: box,
    rootBounds: new DOMRect(0, 0, 100, 100),
  };
}
type IoCallback = (entries: Partial<IntersectionObserverEntry>[]) => void;
const observed = new Map<Element, Set<IoCallback>>();
class FakeIntersectionObserver {
  constructor(private readonly cb: IoCallback) {}
  observe(el: Element): void {
    const set = observed.get(el) ?? new Set();
    set.add(this.cb);
    observed.set(el, set);
    this.cb([placed(el, !startsOffScreen(el))]);
  }
  unobserve(el: Element): void {
    observed.get(el)?.delete(this.cb);
  }
  disconnect(): void {
    for (const set of observed.values()) set.delete(this.cb);
  }
  takeRecords(): [] {
    return [];
  }
}
if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver =
    FakeIntersectionObserver as unknown as typeof IntersectionObserver;
}
/** Test helper: report `el` as on screen (true) or scrolled out of view above it (false). */
export function intersect(el: Element, isIntersecting: boolean): void {
  for (const cb of observed.get(el) ?? []) cb([placed(el, isIntersecting)]);
}

// jsdom ships no `Element.scrollIntoView` either. The sidebar calls it to bring
// a just-expanded section (or a just-saved draft) into its scrolling band. Same
// deal as ResizeObserver: it is layout behaviour, asserted against a real
// browser (e2e/sidebar-scroll-band.spec.ts), and here it only needs to exist.
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {};
}

// Dictation and calls sit behind Settings → Experimental features (off by
// default). Tests exercise them, so they start with the switch on; the tests
// about the switch itself reset to the product default.
// Imported lazily: a static import here would load the store (and api/rest)
// before each test file's vi.mock is registered, defeating those mocks.
beforeEach(async () => {
  const { usePreferencesStore, usePresenceStore } = await import('@patch/client');
  // A test of the app starts with the link up, as the harness does; a test of being offline says so.
  usePresenceStore.setState({ connection: 'connected', accountId: 'test-account' });
  const { DEFAULT_SHARED_SETTINGS } = await import('@patch/wire');
  usePreferencesStore.setState({
    preferences: {
      ...DEFAULT_SHARED_SETTINGS,
      ...EXPERIMENTAL_ON,
      experimentalInbox: true,
    },
  });
});

// Imported lazily like the preferences store: it reaches the websocket client and, through it,
// everything a test may mock (windows, navigation).
afterEach(async () => {
  cleanup();
  startsOffScreen = () => false;
  // Unsent attachments live in a module-level store keyed by chat.
  useComposerAttachmentStore.getState()._reset();
  // Unsent text lives in a module-level store keyed by chat too.
  useComposerDraftStore.getState()._reset();
  // What this device kept from the server is per test too.
  await import('../clientPlatform.js');
  const client = await import('@patch/client');
  client.clearDeviceCopies();
  client.clearMediaLinks();
  for (const e of client.outbox.list())
    client.outbox.discard(e.kind === 'turn' ? e.chatId : e.lane, e.localId);
  // Unsaved job-form drafts persist per job; none may carry into the next test.
  useJobDraftStore.getState()._reset();
  // What is open is per test too.
  {
    const { useLayoutStore } = await import('../stores/layoutStore.js');
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  }
});

// A call keeps time in a dedicated worker (lib/callClock.ts), which jsdom does
// not have. Unit tests run the call's clock on the page's own timers instead, so
// vi.useFakeTimers() drives a call's line as it drives everything else. The
// worker clock itself is tested in callClock.test.ts and in a real browser in
// e2e/voice-call-background.spec.ts.
vi.mock('../lib/callClock.js', () => ({
  callClock: {
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
}));
