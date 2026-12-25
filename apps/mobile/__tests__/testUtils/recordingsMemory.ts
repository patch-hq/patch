// Recordings kept in memory for every test, under one account; a test that means the real files unmocks this.
import { vi } from 'vitest';
import { memoryRecordingStore } from '@patch/client/testing';

vi.mock('../../src/lib/recordings', () => ({
  recordings: { store: memoryRecordingStore(), accountId: () => 'a1' },
  roomToRecord: vi.fn(async () => true),
}));
