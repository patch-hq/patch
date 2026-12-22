import { describe, it, expect, vi } from 'vitest';
import {
  applySidebarView,
  listFilterParts,
  sidebarViewFrom,
  sidebarViewTriggerLabel,
  SIDEBAR_VIEW_OPTIONS,
} from '../src/index.js';

describe('sidebarViewFrom', () => {
  it('reads the list filter', () => {
    expect(sidebarViewFrom(false, 'all')).toBe('all');
    expect(sidebarViewFrom(false, 'ready')).toBe('ready');
  });

  it('batch mode wins over the filter', () => {
    expect(sidebarViewFrom(true, 'working')).toBe('batch');
  });
});

describe('applySidebarView', () => {
  const actions = () => ({ setBatchMode: vi.fn(), setFilter: vi.fn() });

  it('batch: batch mode on, the filter cleared', () => {
    const a = actions();
    applySidebarView('batch', a);
    expect(a.setBatchMode).toHaveBeenCalledWith(true);
    expect(a.setFilter).toHaveBeenCalledWith('all');
  });

  it.each(['all', 'unread', 'ready', 'working', 'waiting', 'failed'] as const)(
    '%s: batch mode off, the filter set',
    (v) => {
      const a = actions();
      applySidebarView(v, a);
      expect(a.setBatchMode).toHaveBeenCalledWith(false);
      expect(a.setFilter).toHaveBeenCalledWith(v);
    },
  );
});

describe('listFilterParts', () => {
  it('Unread is the attention queue; Ready is the done state; the rest are their own state', () => {
    expect(listFilterParts('unread')).toEqual({ attentionOnly: true, stateFilter: 'all' });
    expect(listFilterParts('ready')).toEqual({ attentionOnly: false, stateFilter: 'done' });
    expect(listFilterParts('failed')).toEqual({ attentionOnly: false, stateFilter: 'failed' });
    expect(listFilterParts('all')).toEqual({ attentionOnly: false, stateFilter: 'all' });
  });
});

describe('sidebarViewTriggerLabel', () => {
  it('reads "All chats" for the default, and the bare option label otherwise', () => {
    expect(sidebarViewTriggerLabel('all')).toBe('All chats');
    expect(sidebarViewTriggerLabel('unread')).toBe('Unread');
    expect(sidebarViewTriggerLabel('waiting')).toBe('Waiting on you');
    expect(sidebarViewTriggerLabel('batch')).toBe('Batch');
  });
});

describe('SIDEBAR_VIEW_OPTIONS', () => {
  it('is exactly the seven options the spec names, in order', () => {
    expect(SIDEBAR_VIEW_OPTIONS.map((o) => o.label)).toEqual([
      'All',
      'Unread',
      'Ready',
      'Working',
      'Waiting on you',
      'Failed',
      'Batch',
    ]);
  });
});
