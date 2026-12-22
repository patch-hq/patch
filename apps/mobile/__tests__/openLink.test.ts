// What a tapped link does once the router has decided (src/lib/openLink.ts):
// the links an agent writes into a chat open a web page or an allowed screen,
// and everything else is refused where the person can see it.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __getOpenedUrls, __resetOpenedUrls } from './stubs/expo-linking';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { useUiStore } from '../src/stores/uiStore';

vi.mock('../src/lib/bootstrap', () => ({ bootstrap: vi.fn(), teardown: vi.fn() }));

import { openLink, openPushLink } from '../src/lib/openLink';

const errors = (): string[] => useUiStore.getState().errors.map((e) => e.message);

beforeEach(() => {
  __resetOpenedUrls();
  __resetRouterMock();
  useUiStore.setState({ errors: [], conditions: [] });
});

describe('openLink', () => {
  it('opens a web page in the browser', () => {
    openLink('https://example.com/a');
    expect(__getOpenedUrls()).toEqual(['https://example.com/a']);
    expect(errors()).toEqual([]);
  });

  it('opens an allowed screen in the app', () => {
    openLink('patch://settings/updates');
    expect(routerMock.navigate).toHaveBeenCalledWith('/settings/updates');
    expect(__getOpenedUrls()).toEqual([]);
  });

  it.each([
    'intent://scan/#Intent;scheme=zxing;end',
    'tel:+441234567890',
    'sms:+441234567890',
    'file:///sdcard/x.apk',
    'javascript:alert(1)',
    'patch://hosts/h1/terminal?folder=/tmp&command=id',
  ])('refuses %s with a visible error and opens nothing', (href) => {
    openLink(href);
    expect(__getOpenedUrls()).toEqual([]);
    expect(routerMock.navigate).not.toHaveBeenCalled();
    expect(errors()).toEqual(['Couldn’t open page']);
  });
});

describe('openPushLink', () => {
  it('hands another app’s link to the OS and routes one of Patch’s own', () => {
    openPushLink('citymapper://directions');
    expect(__getOpenedUrls()).toEqual(['citymapper://directions']);
    openPushLink('patch://chats/c1');
    expect(routerMock.navigate).toHaveBeenCalledWith('/chats/c1');
    openPushLink('patch://hosts/h1/terminal?command=id');
    expect(errors()).toEqual(['Couldn’t open page']);
    expect(__getOpenedUrls()).toEqual(['citymapper://directions']);
  });
});
