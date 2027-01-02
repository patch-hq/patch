// Signing out forgets what the phone kept for the account (spec/12 § Device copies), so the next
// account signed in on it finds nothing of the last.

import { describe, it, expect, vi } from 'vitest';
import { jobsCopy, usePresenceStore, createAccountStore, useGoalDraftStore } from '@patch/client';

vi.mock('../src/api/rest', () => ({ api: { revoke: vi.fn().mockResolvedValue(undefined) } }));

import { deactivateThisDevice } from '../src/lib/signOut';
import { store, setIdentity, loadAccountId } from '../src/lib/credential';
import { useSubscriptionsStore } from '../src/stores/subscriptionsStore';
import { useMemoriesStore } from '../src/stores/memoriesStore';
import { useReadRate } from '../src/lib/readRate';
import { saveEvents, heldChatIds, discardPendingTranscripts } from '../src/lib/transcriptCache';

describe('deactivateThisDevice', () => {
  it('clears the device copies with the credential', async () => {
    jobsCopy().set({ jobs: [{ id: 'j1' }] } as never);
    await deactivateThisDevice();
    expect(jobsCopy().use.getState().value).toBeUndefined();
  });

  it('leaves nothing of the first account for the next one, and keeps what belongs to the phone', async () => {
    setIdentity('account-a', 'surface-a');
    useSubscriptionsStore.setState({ byChat: { c1: [{ jobId: 'j' } as never] } });
    useMemoriesStore.getState().changed();
    useGoalDraftStore.setState({ drafts: { c1: { base: [], lines: [] } } });
    store().set('patch.goalDraft:c1', '{"base":[],"lines":[]}');
    usePresenceStore.getState().setIdentity('account-a', 'surface-a');
    usePresenceStore.getState().setHosts([{ hostId: 'h1', online: true, accounts: [] }] as never);
    saveEvents('c1', [{ seq: 1 }], { from: 1, to: 1 } as never);
    store().set('patch.handover.last', '{"from":"account-a"}');
    const later = createAccountStore<{ n: number }>(() => ({ n: 0 }));
    later.setState({ n: 1 });
    store().set('patch.readRate', 1.5);
    useReadRate.setState({ rate: 1.5 });

    await deactivateThisDevice();
    discardPendingTranscripts();

    setIdentity('account-b', 'surface-b');
    expect(loadAccountId()).toBe('account-b');
    expect(useSubscriptionsStore.getState().byChat).toEqual({});
    expect(useMemoriesStore.getState().version).toBe(0);
    expect(useGoalDraftStore.getState().drafts).toEqual({});
    expect(usePresenceStore.getState().hosts).toEqual({});
    expect(usePresenceStore.getState().accountId).toBeNull();
    expect(later.getState().n).toBe(0);
    expect(heldChatIds().size).toBe(0);
    expect(store().getString('patch.handover.last')).toBeUndefined();
    expect(store().getString('patch.goalDraft:c1')).toBeUndefined();
    expect(useReadRate.getState().rate).toBe(1.5);
    expect(store().getNumber('patch.readRate')).toBe(1.5);
  });
});
