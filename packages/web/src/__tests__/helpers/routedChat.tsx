import type { JSX } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { Connection } from '@patch/client';
import { ChatRoute } from '../../routes/ChatRoute.js';

/** A chat tab's content with its chat and `?seq=` jump target taken from a test router, so a test can mount it at a path. */
export function RoutedChat({
  ws,
  focused = true,
  onSeqConsumed,
}: {
  ws: Connection | null;
  focused?: boolean;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const { chatId = '' } = useParams<{ chatId: string }>();
  const [search, setSearch] = useSearchParams();
  const seq = search.get('seq');
  return (
    <ChatRoute
      key={chatId}
      ws={ws}
      chatId={chatId}
      focused={focused}
      initialSeq={seq === null ? null : Number(seq)}
      onSeqConsumed={() => {
        setSearch({}, { replace: true });
        onSeqConsumed?.();
      }}
    />
  );
}
