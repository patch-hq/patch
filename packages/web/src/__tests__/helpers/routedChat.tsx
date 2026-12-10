import type { JSX } from 'react';
import { useParams } from 'react-router-dom';
import type { PatchWs } from '../../api/ws.js';
import { ChatRoute } from '../../routes/ChatRoute.js';

/** A chat tab's content with its chat taken from a test router's `:chatId`, so a test can mount it at a path. */
export function RoutedChat({
  ws,
  focused = true,
  initialSeq = null,
  onSeqConsumed,
}: {
  ws: PatchWs | null;
  focused?: boolean;
  initialSeq?: number | null;
  onSeqConsumed?: () => void;
}): JSX.Element {
  const { chatId = '' } = useParams<{ chatId: string }>();
  return (
    <ChatRoute
      key={chatId}
      ws={ws}
      chatId={chatId}
      focused={focused}
      initialSeq={initialSeq}
      onSeqConsumed={onSeqConsumed}
    />
  );
}
