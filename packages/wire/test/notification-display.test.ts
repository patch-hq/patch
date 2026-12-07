import { describe, expect, it } from 'vitest';
import { shouldShowNotification } from '../src/notification-display.js';

describe('shouldShowNotification', () => {
  it.each([['silent'], ['normal'], [undefined]] as const)(
    'drops a %s notification about the chat on screen',
    (priority) => {
      expect(shouldShowNotification(priority, true)).toBe(false);
    },
  );

  it.each([['silent'], ['normal'], ['urgent'], [undefined]] as const)(
    'shows a %s notification about any other chat',
    (priority) => {
      expect(shouldShowNotification(priority, false)).toBe(true);
    },
  );

  it('shows an urgent notification about the chat on screen', () => {
    expect(shouldShowNotification('urgent', true)).toBe(true);
  });
});
