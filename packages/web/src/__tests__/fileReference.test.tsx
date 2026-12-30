import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useChatStore } from '@patch/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { MessageMarkdown } from '../chat/timeline/messageParts.js';
import { useFilesUiStore } from '../files/filesUiStore.js';
import * as open from '../lib/open.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const show = (role: string, content: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MessageMarkdown role={role} chatId="c1" content={content} streaming={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('a file named in a sent message', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('is a pill with its name that opens it; a folder opens in Files', () => {
    useChatStore.getState().hydrate([{ chatId: 'c1', hostId: 'h1', folder: '/work/app' } as never]);
    const openRef = vi.spyOn(open, 'openRef').mockImplementation(() => {});
    show('user', 'fix @"app/(tabs)/my page.tsx" and @"docs/" for @tom');
    const [file, folder, ...rest] = screen.getAllByTestId('msg-file-link');
    expect(rest).toEqual([]);
    expect(file).toHaveTextContent('my page.tsx');
    fireEvent.click(file!);
    expect(openRef).toHaveBeenCalledWith(
      { kind: 'file', hostId: 'h1', path: '/work/app/app/(tabs)/my page.tsx' },
      'add',
    );
    const showFolder = vi.spyOn(useFilesUiStore.getState(), 'showFolder');
    fireEvent.click(folder!);
    expect(folder).toHaveTextContent('docs');
    expect(showFolder).toHaveBeenCalledWith('h1', '/work/app/docs');
  });

  it('is left as text in what an agent wrote', () => {
    show('assistant', 'see @"a.ts"');
    expect(screen.queryByTestId('msg-file-link')).toBeNull();
  });
});
