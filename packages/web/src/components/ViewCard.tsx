// ViewCard — a view in a transcript (spec/14 § Views): its title, how many items
// it holds and how many marks are waiting to be sent, and an Open button that
// puts it beside this chat.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';
import { api } from '../api/rest.js';
import { ResourceCard } from './ResourceCard.js';
import { openRef } from '../lib/open.js';

export function ViewCard({
  viewId,
  title,
  chatId,
}: {
  viewId: string;
  title: string;
  chatId: string;
}): JSX.Element {
  const { data: view, error } = useQuery({
    queryKey: ['view', viewId],
    queryFn: () => api.getView(viewId),
    refetchInterval: 10_000,
  });
  return (
    <ResourceCard
      testId="view-card"
      icon={<ListChecks size={14} aria-hidden />}
      title={view?.title ?? title}
      error={error ? `View unavailable: ${(error as Error).message}` : null}
      meta={
        view ? (
          <>
            {view.data.items.length} {view.data.items.length === 1 ? 'item' : 'items'}
            {view.unsent > 0 ? ` · ${view.unsent} to send` : ''}
          </>
        ) : null
      }
      onOpen={() => openRef({ kind: 'view', chatId, viewId }, 'add')}
    />
  );
}
