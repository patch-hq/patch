import { describe, it, expect } from 'vitest';
import { whenLabel } from '../components/SidebarChatRow.js';
import type { ChatRow } from '../stores/types.js';

const row = { lastUpdated: Date.now() - 3 * 3_600_000 } as ChatRow;

describe('whenLabel', () => {
  it('names an archive date as archived', () => {
    expect(whenLabel(row, new Date(2026, 10, 13, 19, 50).getTime())).toMatch(/^Archived /);
  });
  it('shows last activity, not an archive date, when none was recorded', () => {
    expect(whenLabel(row)).toBe('3h');
  });
});
