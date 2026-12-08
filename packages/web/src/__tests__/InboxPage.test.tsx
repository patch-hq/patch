// The Inbox page: a report's markdown body is drawn as markdown (lists keep
// their bullets), and an empty Inbox says so once.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { InboxPage } from '../components/InboxPage.js';
import { useInboxStore } from '../stores/inboxStore.js';

afterEach(() => {
  cleanup();
  useInboxStore.getState().set([]);
});

function renderPage(): void {
  render(
    <MemoryRouter>
      <InboxPage />
    </MemoryRouter>,
  );
}

describe('InboxPage', () => {
  it('draws a report body inside the markdown styles, so lists keep their bullets', () => {
    useInboxStore.getState().set([
      {
        kind: 'report',
        id: 'r1',
        from: 'Email job',
        at: Date.now(),
        title: 'Morning email report',
        body: '3 need a reply:\n\n- Ruth\n- Plumber',
        done: false,
      },
    ]);
    renderPage();
    const list = screen.getByTestId('inbox-card-r1').querySelector('.md ul');
    expect(list?.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByTestId('inbox-count').textContent).toBe('1 waiting');
  });

  it('says nothing is waiting once, with no zero count', () => {
    renderPage();
    expect(screen.getByTestId('inbox-empty').textContent).toBe('Nothing waiting.');
    expect(screen.queryByTestId('inbox-count')).toBeNull();
  });
});
