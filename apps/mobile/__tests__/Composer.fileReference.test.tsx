// Composer — file references (spec/15 § File references): `@` lists the host's answer, a row names the
// file in the message, and a tap on the chip opens it.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import {
  configureDelivery,
  useChatStore,
  useComposerDraftStore,
  usePresenceStore,
  useSearchStore,
  type Subject,
} from '@patch/client';
import {
  actSync,
  byTestId,
  byType,
  findAllHost,
  findHost,
  queryHost,
  renderRN,
} from './testUtils/render';
import { openFiles, resetTabs } from './testUtils/tabs';
import { __clearAllMmkv } from './stubs/mmkv';

vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), models: vi.fn() },
}));

import { Composer } from '../src/components/Composer';
import { FileChip } from '../src/components/FileChip';
import { SkillChipChatContext } from '../src/components/SkillChip';
import { SubjectContext } from '../src/lib/workspace';

const CHAT: Subject = { kind: 'chat', chatId: 'c1' };
let sent: Array<Record<string, unknown>> = [];
let r: ReactTestRenderer;

const input = () => findHost(r.root, byType('TextInput'));
const type = (text: string) =>
  actSync(() => {
    input().props['onChangeText'](text);
    input().props['onSelectionChange']({
      nativeEvent: { selection: { start: text.length, end: text.length } },
    });
  });
const answer = (files: string[], folders: string[] = []) =>
  actSync(() => {
    const searchId = sent.findLast((e) => e['type'] === 'patch.host_search.request')!['searchId'];
    const { ingest } = useSearchStore.getState();
    ingest({ type: 'patch.host_search.result', searchId, files, folders } as never);
    ingest({ type: 'patch.host_search.done', searchId, ok: true } as never);
  });

beforeEach(() => {
  resetTabs();
  __clearAllMmkv();
  sent = [];
  configureDelivery({ send: (e: never) => void sent.push(e), outbox: {} } as never);
  usePresenceStore.setState({ connection: 'connected', hostOnline: true, hostsSeeded: true });
  useSearchStore.getState()._reset();
  useComposerDraftStore.getState()._reset();
  useChatStore.getState()._reset();
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'h1',
      name: 'Chat',
      folder: '/work/app',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      lastUpdated: 1,
      permissionMode: 'default',
    } as never,
  ]);
  r = renderRN(
    <SubjectContext.Provider value={CHAT}>
      <Composer chatId="c1" folder="/work/app" />
    </SubjectContext.Provider>,
  );
});
afterEach(() => r.unmount());

describe('Composer — file references', () => {
  it('lists what the host finds, and a tap names the file in the message', () => {
    type('fix @sto');
    answer(['src/my stops.ts'], ['stops']);
    const rows = findAllHost(r.root, (n) => String(n.props['testID']).startsWith('file-option-'));
    expect(rows.map((n) => n.props['testID'])).toEqual([
      'file-option-stops/',
      'file-option-src/my stops.ts',
    ]);
    actSync(() => findHost(r.root, byTestId('file-option-src/my stops.ts')).props['onPress']());
    expect(input().props['value']).toBe('fix @"src/my stops.ts" ');
    expect(queryHost(r.root, byTestId('file-menu'))).toBeNull();
  });

  it('says when nothing matches', () => {
    type('@zzz');
    answer([]);
    expect(findHost(r.root, byTestId('file-menu-note')).props['children']).toBe('No matching file');
  });

  it('a tap on a chip opens its file, and Backspace after it removes it whole', () => {
    type('fix @"src/a.ts" ');
    actSync(() => {
      input().props['onPressIn']();
      input().props['onPress']();
      input().props['onSelectionChange']({ nativeEvent: { selection: { start: 8, end: 8 } } });
    });
    expect(openFiles(CHAT)).toEqual([{ kind: 'file', hostId: 'h1', path: '/work/app/src/a.ts' }]);
    type('fix @"src/a.ts" ');
    actSync(() => input().props['onKeyPress']({ nativeEvent: { key: 'Backspace' } }));
    expect(input().props['value']).toBe('fix ');
  });
});

describe('a file named in a sent message', () => {
  it('is a pill that opens it', () => {
    const pill = renderRN(
      <SubjectContext.Provider value={CHAT}>
        <SkillChipChatContext.Provider value="c1">
          <FileChip path="src/a.ts" />
        </SkillChipChatContext.Provider>
      </SubjectContext.Provider>,
    );
    actSync(() => findHost(pill.root, byTestId('msg-file-chip')).props['onPress']());
    expect(openFiles(CHAT)).toEqual([{ kind: 'file', hostId: 'h1', path: '/work/app/src/a.ts' }]);
    pill.unmount();
  });
});
