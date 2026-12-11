import { describe, it, expect } from 'vitest';
import { resolveDeepLink, chatLinkRoute } from '../src/lib/deepLink';

describe('resolveDeepLink (launcher long-press shortcuts + patch:// links)', () => {
  it('routes the Manager voice-note shortcut to a voice-note action', () => {
    expect(resolveDeepLink('patch://voice-note?chat=thread_manager')).toEqual({
      kind: 'voice-note',
      chatId: 'thread_manager',
    });
  });

  it('defaults voice-note to Manager when no chat param is given', () => {
    expect(resolveDeepLink('patch://voice-note')).toEqual({
      kind: 'voice-note',
      chatId: 'thread_manager',
    });
  });

  it('routes patch://call to a call on the named chat, Manager by default', () => {
    expect(resolveDeepLink('patch://call?chat=thread_speakers')).toEqual({
      kind: 'call',
      chatId: 'thread_speakers',
    });
    expect(resolveDeepLink('patch://call')).toEqual({ kind: 'call', chatId: 'thread_manager' });
  });

  it('routes the New chat shortcut to the new-chat sheet', () => {
    expect(resolveDeepLink('patch://new-chat')).toEqual({
      kind: 'navigate',
      route: '/new-chat',
    });
  });

  it('routes a patch://chats/<id> link to the chat detail', () => {
    expect(resolveDeepLink('patch://chats/thread_manager')).toEqual({
      kind: 'navigate',
      route: '/chats/thread_manager',
    });
  });

  it('also resolves when the whole "chats/<id>" segment lands in `path` (host empty)', () => {
    // A triple-slash form: withoutScheme = "/chats/id123" → hostname="" (the
    // "host === 'chats'" branch is false), so the chatId comes out of
    // path.split('/').slice(1) instead of `path` directly.
    expect(resolveDeepLink('patch:///chats/thread_speakers')).toEqual({
      kind: 'navigate',
      route: '/chats/thread_speakers',
    });
  });

  it('routes a settings page link to that page', () => {
    expect(resolveDeepLink('patch://settings/updates')).toEqual({
      kind: 'navigate',
      route: '/settings/updates',
    });
  });

  it('routes patch://home to the tab navigator root', () => {
    expect(resolveDeepLink('patch://home')).toEqual({
      kind: 'navigate',
      route: '/(tabs)/chats',
    });
  });

  it('returns null for "settings" with no page', () => {
    expect(resolveDeepLink('patch://settings')).toBeNull();
  });

  it('returns null for "chats" with no id at all', () => {
    expect(resolveDeepLink('patch://chats')).toBeNull();
  });

  it('routes patch://chats?view=unread to the Chats tab on its Unread view', () => {
    expect(resolveDeepLink('patch://chats?view=unread')).toEqual({
      kind: 'navigate',
      route: '/(tabs)/chats?view=unread',
    });
  });

  it('prefers the chat when a link names one and a view', () => {
    expect(resolveDeepLink('patch://chats/c1?view=unread')).toEqual({
      kind: 'navigate',
      route: '/chats/c1',
    });
  });

  it('returns null for a view the Chats tab does not know', () => {
    expect(resolveDeepLink('patch://chats?view=nope')).toBeNull();
  });

  it('ignores a credential link (paired before routing, app/+native-intent.tsx)', () => {
    expect(resolveDeepLink('patch://pair?credential=abc.def.ghi')).toBeNull();
  });

  it('returns null for null/empty/unknown links', () => {
    expect(resolveDeepLink(null)).toBeNull();
    expect(resolveDeepLink(undefined)).toBeNull();
    expect(resolveDeepLink('patch://nonsense')).toBeNull();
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
