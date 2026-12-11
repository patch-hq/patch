import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';

const sendBrowser = vi.fn();
vi.mock('../lib/browserView.js', async (orig) => ({
  ...(await orig<typeof import('../lib/browserView.js')>()),
  sendBrowser: (e: unknown) => sendBrowser(e),
}));

import { SignInCard } from '../components/SignInCard.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { findByRef } from '../model/select.js';
import { chat, group, layout } from './layoutFixtures.js';

beforeEach(() => {
  useBrowserHandoffStore.getState().reset();
  sendBrowser.mockReset();
  useLayoutStore.getState().load(layout(group('g1', [chat('c1')]), 'g1'));
});
afterEach(cleanup);

const handoff = {
  handoffId: 'h1',
  tabId: 't1',
  reason: 'Needs your login to see the open orders',
  startedAt: 1,
};

describe('SignInCard', () => {
  it('draws nothing without a hand-off', () => {
    const { container } = render(<SignInCard chatId="c1" />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the site, the reason, Open browser and Done for a hand-off', () => {
    useBrowserHandoffStore.setState({
      handoffs: { c1: handoff },
      status: {
        c1: {
          active: false,
          tabs: [{ tabId: 't1', url: 'https://portal.acmesupply.com/login' }],
          since: 1,
        } as never,
      },
    });
    render(<SignInCard chatId="c1" />);
    expect(screen.getByTestId('signin-site')).toHaveTextContent('portal.acmesupply.com');
    expect(screen.getByTestId('signin-reason')).toHaveTextContent(handoff.reason);
    fireEvent.click(screen.getByTestId('signin-open'));
    expect(findByRef(useLayoutStore.getState(), { kind: 'browser', chatId: 'c1' })).toBeDefined();
    fireEvent.click(screen.getByTestId('signin-done'));
    expect(sendBrowser).toHaveBeenCalledWith({
      type: 'patch.browser_handoff.control',
      chatId: 'c1',
      handoffId: 'h1',
      action: 'done',
    });
  });
});
