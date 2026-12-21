// batchNotifier — spec/14 § Batch mode. The server decides when to check in
// (spec/09 § Batch check-in); this is just `showBatch()` (the "take me there"
// both the sidebar and a clicked notification use) and the polling watcher.

import type { BatchResponse } from '@patch/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockClientApi } from './mockClientApi.js';

const getBatch = vi.fn<() => Promise<BatchResponse>>();

mockClientApi({
  getBatch,
  startBatch: vi.fn(),
  removeBatchMember: vi.fn(),
  checkInBatchNow: vi.fn(),
  markBatchOpened: vi.fn(),
});

describe('showBatch', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { useBatchStore } = await import('@patch/client');
    const { useUiStore } = await import('../stores/uiStore.js');
    useBatchStore.getState()._reset();
    useUiStore.getState().setSidebarCollapsed(true);
  });

  it('reveals the sidebar and switches its view to Batch', async () => {
    const { showBatch } = await import('../lib/batchNotifier.js');
    const { useBatchStore } = await import('@patch/client');
    const { useUiStore } = await import('../stores/uiStore.js');
    showBatch();
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(useBatchStore.getState().mode).toBe('batch');
  });
});
