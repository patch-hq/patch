import type { PairingRelay } from '@patch/wire';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { redirectSystemPath } from '../app/+native-intent';
import { clearRoute, setRoute } from '../src/config';
import { chatLinkRoute, copiedChatLink, routeLink } from '../src/lib/linkRouter';
import { useUiStore } from '../src/stores/uiStore';

const screen = (route: string) => ({ kind: 'screen', route });

describe('routeLink — the screens a link can open', () => {
  it.each([
    // A plain launch from the home screen.
    ['patch:///', '/'],
    ['patch://home', '/(tabs)/chats'],
    ['patch://new-chat', '/new-chat'],
    ['patch://chats/thread_manager', '/chats/thread_manager'],
    // The triple-slash form puts the whole route in the path.
    ['patch:///chats/thread_speakers', '/chats/thread_speakers'],
    ['patch://chats?view=unread', '/(tabs)/chats?view=unread'],
    ['patch://chats/c1?view=unread', '/chats/c1'],
    ['patch://settings/updates', '/settings/updates'],
    // A link that names a card opens the chat on that card.
    ['patch://chats/c1?card=d%201', '/chats/c1?card=d%201'],
    ['patch:///chats/c1?card=d1', '/chats/c1?card=d1'],
  ])('%s → %s', (url, route) => {
    expect(routeLink(url)).toEqual(screen(route));
  });

  it('a call or voice-note link opens that chat, the Manager by default, and starts nothing', () => {
    expect(routeLink('patch://call?chat=thread_speakers')).toEqual(
      screen('/chats/thread_speakers'),
    );
    expect(routeLink('patch://call')).toEqual(screen('/chats/thread_manager'));
    expect(routeLink('patch:///call?chat=c1')).toEqual(screen('/chats/c1'));
    expect(routeLink('patch://voice-note?chat=c9')).toEqual(screen('/chats/c9'));
    expect(routeLink('patch://voice-note')).toEqual(screen('/chats/thread_manager'));
  });

  it('a new-chat link carries its text, whatever is in it', () => {
    const text = `a & b?\n\n50% + é #1 ${'long '.repeat(1000)}`;
    const route = `/new-chat?text=${encodeURIComponent(text)}`;
    expect(routeLink(`patch://new-chat?text=${encodeURIComponent(text)}`)).toEqual(screen(route));
    expect(routeLink('patch://new-chat?text=hi&call=call&draftId=d1')).toEqual(
      screen('/new-chat?text=hi'),
    );
  });

  it('carries no query parameter the route did not name', () => {
    expect(routeLink('patch://chats/c1?command=id&folder=/tmp')).toEqual(screen('/chats/c1'));
    expect(routeLink('patch://settings/updates?install=1')).toEqual(screen('/settings/updates'));
    expect(routeLink('patch://new-chat?prompt=rm')).toEqual(screen('/new-chat'));
  });
});

describe('routeLink — everything else', () => {
  it('an http(s) link is a page for the browser', () => {
    expect(routeLink('https://example.com/a?b=1')).toEqual({
      kind: 'browser',
      url: 'https://example.com/a?b=1',
    });
    expect(routeLink('HTTP://example.com')).toEqual({ kind: 'browser', url: 'HTTP://example.com' });
  });

  it.each(['patch://pair', 'patch-voice://pair', 'other://x'])(
    'a refused %s link is named without its query, which can carry a secret',
    (link) => {
      const { reason } = routeLink(`${link}?code=s3cret#s3cret`) as { reason: string };
      expect(reason).toContain(link);
      expect(reason).not.toContain('s3cret');
    },
  );

  it("a chat on this phone's own server opens in the app; its other pages open in the browser", () => {
    const chat = 'https://patch.example/app/chats/c1?seq=4';
    expect(routeLink(chat)).toEqual({ kind: 'browser', url: chat });
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    expect(routeLink(chat)).toEqual(screen('/chats/c1'));
    for (const url of [
      'https://patch.example/app/chats/c1/artifacts/a1',
      'https://patch.example/app/pair?credential=a.b.c',
      'https://other.example/app/chats/c1',
    ])
      expect(routeLink(url)).toEqual({ kind: 'browser', url });
    clearRoute();
  });

  it.each([
    'patch://hosts/h1/terminal?folder=/tmp&command=id',
    'patch:///hosts/h1/terminal?command=id',
    'patch://nonsense',
    'patch://pair',
    'patch://chats',
    'patch://chats?view=nope',
    'patch://settings',
    'patch://settings/no-such-page',
    'patch://screen',
    'patch://pads/p1',
    // The file screens are tabs of a workspace, not routes: no link reaches them, even by their old paths.
    'patch://files/file?hostId=h&path=%2Fa',
    'patch://files/folder?hostId=h&path=%2Fa',
    'patch:///files/file?hostId=h&path=%2Fa',
    '/files/file?hostId=h&path=%2Fa',
    '/files/folder?hostId=h&path=%2Fa',
    'patch://open-file?kind=files',
    'intent://scan/#Intent;scheme=zxing;end',
    'tel:+441234567890',
    'sms:+441234567890?body=hi',
    'file:///sdcard/Download/x.apk',
    'javascript:alert(1)',
    'citymapper://directions',
    '/hosts/h1/terminal?command=id',
    '',
  ])('refuses %s with a reason', (url) => {
    const decision = routeLink(url);
    expect(decision.kind).toBe('refused');
    expect((decision as { reason: string }).reason.length).toBeGreaterThan(0);
  });
});

describe('a link from the system', () => {
  const errors = (): string[] => useUiStore.getState().errors.map((e) => e.message);
  beforeEach(() => useUiStore.setState({ errors: [] }));

  it('hands the router only a route from the allow-list', () => {
    expect(redirectSystemPath({ path: 'patch://chats/c1', initial: true })).toBe('/chats/c1');
    for (const path of ['patch:///call?chat=c1', 'patch://voice-note?chat=c1']) {
      expect(redirectSystemPath({ path, initial: false })).toBe('/chats/c1');
    }
    expect(errors()).toEqual([]);
  });

  it('opens the start, saying nothing, when the app is launched with no link', () => {
    expect(redirectSystemPath({ path: 'patch:///', initial: true })).toBe('/');
    expect(errors()).toEqual([]);
  });

  it('refuses a link to the terminal, visibly, and opens the start when it launched the app', () => {
    const path = 'patch://hosts/h1/terminal?folder=/tmp&command=id';
    expect(redirectSystemPath({ path, initial: true })).toBe('/');
    expect(errors()).toEqual(['Couldn’t open page']);
    expect(redirectSystemPath({ path, initial: false })).toBeNull();
  });
});

describe('copiedChatLink', () => {
  afterEach(clearRoute);

  it('is the page on the server, and opens the chat here', () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    expect(copiedChatLink('a1')).toBe('https://patch.example/app/chats/a1');
    expect(chatLinkRoute(copiedChatLink('a1'))).toBe('/chats/a1');
  });

  it('is the app address through a relay, which hides the server address', () => {
    setRoute({ kind: 'relay', relay: { url: 'wss://relay.example' } as PairingRelay });
    expect(copiedChatLink('a1')).toBe('patch://chats/a1');
  });
});

describe('chatLinkRoute', () => {
  it('maps both chat link forms to the chat route and rejects everything else', () => {
    expect(chatLinkRoute('/chats/a1')).toBe('/chats/a1');
    expect(chatLinkRoute('patch://chats/a1')).toBe('/chats/a1');
    expect(chatLinkRoute('/chats/new')).toBeNull();
    expect(chatLinkRoute('https://example.com/chats/a1')).toBeNull();
    expect(chatLinkRoute('/chats/a1/extra')).toBeNull();
  });
});
