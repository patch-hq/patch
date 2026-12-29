// A web tab shows the page's icon, and the kind's own icon when that one does not load.

import { describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TabButton } from '../components/TabButton.js';
import type { Tab } from '../model/types.js';

function renderTab(tab: Tab): HTMLElement {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <TabButton
        tab={tab}
        groupId="g1"
        active
        shown
        subject={false}
        closesGroup={false}
        onContextMenu={() => {}}
      />
    </QueryClientProvider>,
  );
  return container;
}

describe('web tab icon', () => {
  const tab = {
    id: 't1',
    ref: { kind: 'web', url: 'https://example.com/' },
    page: { title: 'Example Domain', favicon: 'https://example.com/favicon.ico' },
  } as Tab;

  it('shows the page icon, and the globe once it fails to load', () => {
    const el = renderTab(tab);
    const img = el.querySelector('img.pane-tab-favicon')!;
    expect(img.getAttribute('src')).toBe('https://example.com/favicon.ico');
    fireEvent.error(img);
    expect(el.querySelector('img.pane-tab-favicon')).toBeNull();
    expect(el.querySelector('svg')).not.toBeNull();
  });
});
