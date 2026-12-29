import { describe, expect, it } from 'vitest';
import { appPath, chatLink, sharedChatLink } from '../src/index.js';

const SERVER = 'https://patch.example';

describe('sharedChatLink', () => {
  it('is the page on the server, and leads back to the chat', () => {
    const link = sharedChatLink('c1', `${SERVER}/`);
    expect(link).toBe(`${SERVER}/app/chats/c1`);
    expect(appPath(link, SERVER)).toBe('/chats/c1');
  });

  it('is the app address where no server address is known', () => {
    expect(sharedChatLink('c1', null)).toBe(chatLink('c1'));
  });
});

describe('appPath', () => {
  it.each([
    [chatLink('c1'), '/chats/c1'],
    ['/chats/c1', '/chats/c1'],
    ['/app/chats/c1', '/chats/c1'],
    [`${SERVER}/app/chats/c1`, '/chats/c1'],
    [`${SERVER}/app/chats/c1?seq=4#x`, '/chats/c1?seq=4#x'],
    ['https://PATCH.example:443/app/chats/c1', '/chats/c1'],
  ])('%s is %s in the app', (href, path) => {
    expect(appPath(href, SERVER)).toBe(path);
  });

  it.each([
    'https://example.com/app/chats/c1',
    'https://patch.example.evil.com/app/chats/c1',
    'https://patch.example@evil.com/app/chats/c1',
    'https://patch.example:8443/app/chats/c1',
    'http://patch.example/app/chats/c1',
    SERVER,
    `${SERVER}//evil.com`,
    '//patch.example/app/chats/c1',
    'mailto:a@b.c',
    'javascript:alert(1)',
    '',
  ])('%s leads out of the app', (href) => {
    expect(appPath(href, SERVER)).toBeNull();
  });

  it('knows no server address without a server', () => {
    expect(appPath(`${SERVER}/app/chats/c1`, null)).toBeNull();
    expect(appPath('/chats/c1', null)).toBe('/chats/c1');
  });
});
