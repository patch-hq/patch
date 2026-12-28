import { describe, it, expect, vi } from 'vitest';
import { chatLinkRoute, routeLink } from '../src/lib/linkRouter';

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

  it('a credential link is a request to pair, naming its server, in a test build only', () => {
    vi.stubEnv('EXPO_PUBLIC_PATCH_TEST_LINKS', 'on');
    const link = 'patch://pair?credential=a.b.c&server=http%3A%2F%2F10.0.2.2%3A23000';
    expect(routeLink(link)).toEqual({ kind: 'pair', link, server: 'http://10.0.2.2:23000' });
    expect(routeLink('patch://pair?credential=a.b.c')).toMatchObject({
      kind: 'pair',
      server: null,
    });
    vi.unstubAllEnvs();
    expect(routeLink(link)).toMatchObject({ kind: 'refused' });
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

describe('chatLinkRoute', () => {
  it('maps both chat link forms to the chat route and rejects everything else', () => {
    expect(chatLinkRoute('/chats/a1')).toBe('/chats/a1');
    expect(chatLinkRoute('patch://chats/a1')).toBe('/chats/a1');
    expect(chatLinkRoute('/chats/new')).toBeNull();
    expect(chatLinkRoute('https://example.com/chats/a1')).toBeNull();
    expect(chatLinkRoute('/chats/a1/extra')).toBeNull();
  });
});
