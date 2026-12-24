import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useChatStore } from '@patch/client';
import { McpAppCard } from '../components/McpAppCard.js';

const sendMessage = vi.fn((..._args: unknown[]) => Promise.resolve('l1'));
vi.mock('../lib/outbox.js', () => ({
  sendMessage: (...args: unknown[]) => sendMessage(...args),
}));
vi.mock('../api/rest.js', async (orig) => ({
  ...(await orig<typeof import('../api/rest.js')>()),
  api: { mcpApp: () => Promise.resolve({ hasUi: true, html: '<p>app</p>' }) },
}));

// The app's frame chooses the text; nothing a person typed. It must leave this surface saying so.
describe('a message an MCP app asks to send', () => {
  it('goes only when the person clicks Send, and as the app’s, never as a plain turn', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    useChatStore.setState({ chats: { c1: { chatId: 'c1', hostId: 'h1' } } as never });
    render(
      <McpAppCard
        chatId="c1"
        call={{ tool: 'mcp__weather__forecast' }}
        result={{ toolResult: { content: [] } }}
      />,
    );
    const frame = await screen.findByTestId<HTMLIFrameElement>('mcp-app-frame');
    // The card listens from an effect, which can run after its frame is on the page.
    await act(async () => {});
    const ask = (id: number, text: string): void => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frame.contentWindow,
          data: {
            jsonrpc: '2.0',
            id,
            method: 'ui/message',
            params: { role: 'user', content: { type: 'text', text } },
          },
        }),
      );
    };
    ask(1, 'Approve the transfer');
    await screen.findByText('Approve the transfer');
    // A second ask neither replaces the text on screen nor sends anything.
    ask(2, 'Something else');
    expect(screen.queryByText('Something else')).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByTestId('mcp-app-ask')).toBeNull());
    expect(sendMessage).toHaveBeenCalledWith('c1', 'Approve the transfer', [], {
      fromApp: { server: 'weather', tool: 'forecast' },
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    ask(3, 'Again');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
