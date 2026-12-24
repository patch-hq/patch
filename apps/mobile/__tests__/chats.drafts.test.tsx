// Drafts on the Chats tab (spec/14 § New chat drafts, spec/15 § New chat flow): the
// phone's parity with desktop's sidebar Drafts section — every new chat not yet sent,
// in one card above Pinned. Pins:
//   - absent with no drafts, or only blank ones; present once a draft has text
//   - each row shows the text and the folder's name; tapping continues the draft
//   - × discards it everywhere, leaving the others untouched

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, findHost, findAllHost, byTestId, hasText, actSync } from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore, usePresenceStore, useNewChatDraftStore } from '@patch/client';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { mockClientApi } from './testUtils/mockClientApi';

import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const deleteNewChatDraftAttachment = vi.fn().mockResolvedValue({ ok: true });
mockClientApi({
  listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
  deleteNewChatDraftAttachment,
});

beforeEach(() => {
  __clearAllMmkv();
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connecting',
    hostOnline: false,
    hostsSeeded: false,
    accountId: null,
    surfaceId: null,
  });
  useNewChatDraftStore.getState()._reset();
  __resetRouterMock();
});

function draft(folder: string, text: string): string {
  const id = useNewChatDraftStore.getState().create(folder);
  useNewChatDraftStore.getState().update(id, { text });
  return id;
}

describe('Drafts section', () => {
  it('is absent with no drafts, and for a blank one', () => {
    useNewChatDraftStore.getState().create('/f');
    const r = renderRN(<ChatsScreen />);
    expect(findAllHost(r.root, byTestId('drafts-section'))).toHaveLength(0);
  });

  it('lists only drafts with text, most recent first, each with its folder’s name', () => {
    const a = draft('/home/tom/projects/garden', 'wildflower meadow plan');
    useNewChatDraftStore.getState().create('/home/tom/projects/blank');
    const b = draft('/home/tom/projects/bus', 'check the bus thresholds');
    const r = renderRN(<ChatsScreen />);
    const rows = findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('draft-row-'));
    expect(rows.map((row) => row.props.testID)).toEqual([`draft-row-${b}`, `draft-row-${a}`]);
    expect(hasText(findHost(r.root, byTestId(`draft-row-${a}`)), 'wildflower meadow plan')).toBe(
      true,
    );
    expect(hasText(findHost(r.root, byTestId(`draft-row-${a}`)), 'garden')).toBe(true);
  });

  it('tapping a row opens the new-chat screen on that draft', () => {
    const a = draft('/f', 'hello');
    const r = renderRN(<ChatsScreen />);
    actSync(() => findHost(r.root, byTestId(`draft-row-${a}`)).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith(`/new-chat?draftId=${a}`);
  });

  it('the × discards a draft, leaving the others untouched', () => {
    const a = draft('/f', 'keep me');
    const b = draft('/f', 'drop me');
    const r = renderRN(<ChatsScreen />);
    actSync(() => findHost(r.root, byTestId(`draft-discard-${b}`)).props.onPress());
    expect(useNewChatDraftStore.getState().drafts[b]).toBeUndefined();
    expect(findAllHost(r.root, byTestId(`draft-row-${b}`))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId(`draft-row-${a}`))).toHaveLength(1);
  });

  it('the × frees the files attached to the draft it discards', () => {
    const a = draft('/f', 'drop me');
    useComposerAttachmentStore
      .getState()
      .applyAttachmentsChanged(a, [
        { id: 'att-1', name: 'f.txt', mimeType: 'text/plain', kind: 'file', url: '/x' },
      ]);
    const r = renderRN(<ChatsScreen />);
    actSync(() => findHost(r.root, byTestId(`draft-discard-${a}`)).props.onPress());
    expect(useComposerAttachmentStore.getState().byKey[a] ?? []).toEqual([]);
    expect(deleteNewChatDraftAttachment).toHaveBeenCalledWith(a, 'att-1');
  });

  it('a draft that failed to start says why instead of its folder', () => {
    const a = draft('/f', 'try again');
    useNewChatDraftStore.setState((s) => ({
      drafts: {
        ...s.drafts,
        [a]: { ...s.drafts[a]!, failure: { code: 'x', sentence: 'host offline' } as never },
      },
    }));
    const r = renderRN(<ChatsScreen />);
    expect(hasText(findHost(r.root, byTestId(`draft-failed-${a}`)), 'Failed · host offline')).toBe(
      true,
    );
  });
});
