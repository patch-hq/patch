// PadCard — a Pad in a transcript (spec/14 § Pads). The agent starting or
// updating a Pad, or answering a batch, stamps one into the chat: a picture of
// its first screen, its name, how it stands (Working / N changes / the screens
// it now has) and an Open button that puts it beside this chat.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Layers } from 'lucide-react';
import { api } from '../api/rest.js';
import { openRef } from '../lib/open.js';
import { PadBadge, PadThumb } from './PadsPage.js';
import { count } from '@patch/wire';
import { ResourceCard } from './ResourceCard.js';

export function PadCard({ padId, title }: { padId: string; title: string }): JSX.Element {
  const { data: pad, error } = useQuery({
    queryKey: ['pad', padId],
    queryFn: () => api.getPad(padId),
    refetchInterval: 10_000,
  });
  const screens = pad?.screens.length ?? 0;
  return (
    <ResourceCard
      testId="pad-card"
      icon={<Layers size={14} aria-hidden />}
      title={title}
      thumb={pad ? <PadThumb pad={pad} /> : <div className="pads-thumb" />}
      className={pad?.device === 'phone' ? 'is-phone' : undefined}
      error={error ? `Pad unavailable: ${(error as Error).message}` : null}
      meta={
        pad ? (
          <>
            {count(screens, 'screen')}
            <PadBadge pad={pad} />
          </>
        ) : null
      }
      onOpen={() => openRef({ kind: 'pad', padId }, 'add')}
    />
  );
}
