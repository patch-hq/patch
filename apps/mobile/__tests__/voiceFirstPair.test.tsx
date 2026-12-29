// A first pairing of Patch Voice lands on Chats with the chats listed.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Application from 'expo-application';
import { encodePairingUri, SPECIAL_THREAD_IDS } from '@patch/wire';
import { mockClientApi } from './testUtils/mockClientApi';
import { hasText, renderRN, queryHost, byTestId, actAsync, flush } from './testUtils/render';

const api = vi.hoisted(() => ({
  pairComplete: vi.fn(),
  listChats: vi.fn(),
  settings: vi.fn(),
  me: vi.fn(),
}));
mockClientApi(api);
vi.mock('../src/lib/deviceKey', async (orig) => ({
  ...(await orig<object>()),
  getOrCreateDeviceKeypair: () => ({ publicKey: 'pk' }),
}));
vi.mock('../src/lib/updateSource', () => ({ pointUpdatesAtServer: vi.fn() }));
const ws = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ws, resetWs: vi.fn() }));

import { pairWithCode } from '../src/lib/pairing';
import { VoiceChats } from '../src/voice/VoiceChats';
import { useChatStore } from '@patch/client';
import { credentialFor } from './helpers/accountCredential';

const listRow = (chatId: string, lastUpdated: number) => ({
  chatId,
  hostId: 'h1',
  folder: '/work/garden',
  name: `Chat ${chatId}`,
  status: 'active',
  hidden: false,
  snoozedUntil: null,
  lastUpdated,
});

describe('first pairing in Patch Voice', () => {
  beforeEach(() => {
    (Application as unknown as { __setApplicationId(id: string): void }).__setApplicationId(
      'dev.patchhq.voice',
    );
    api.pairComplete.mockResolvedValue({ credential: credentialFor('A') });
    api.listChats.mockResolvedValue({
      chats: [listRow('a', 1), listRow('b', 2), listRow(SPECIAL_THREAD_IDS.manager, 3)],
    });
    api.settings.mockResolvedValue({ preferences: {}, devices: [] });
  });

  it('lists the chats once the pairing has bootstrapped', async () => {
    const r = renderRN(<VoiceChats />);
    expect(queryHost(r.root, byTestId('voice-chat-a'))).toBeNull();
    await pairWithCode(encodePairingUri({ nonce: 'n', server: 'https://s.example' }));
    await actAsync(flush);
    await actAsync(flush);
    expect(api.listChats).toHaveBeenCalled();
    expect(Object.keys(useChatStore.getState().chats)).toContain('a');
    expect(queryHost(r.root, byTestId('voice-chat-a'))).not.toBeNull();
  });

  it('keeps the list current as chats arrive and are renamed afterwards', async () => {
    const r = renderRN(<VoiceChats />);
    await pairWithCode(encodePairingUri({ nonce: 'n', server: 'https://s.example' }));
    await actAsync(flush);
    await actAsync(async () => {
      useChatStore.getState().mergeChats([listRow('c', 9) as never]);
    });
    expect(queryHost(r.root, byTestId('voice-chat-c'))).not.toBeNull();
    await actAsync(async () => {
      useChatStore.getState().mergeChats([{ ...listRow('c', 9), name: 'Renamed' } as never]);
    });
    expect(hasText(r.root, 'Renamed')).toBe(true);
  });
});
