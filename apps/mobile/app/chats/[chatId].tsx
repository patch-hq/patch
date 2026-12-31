import React from 'react';
import { ChatPreviews } from '../../src/components/chat/ChatPreviews';
import { ArtifactViewerHost } from '../../src/components/ArtifactViewer';
import { BackHandler, KeyboardAvoidingView, Platform, View } from 'react-native';
import { ChatErrorBoundary } from '../../src/components/ChatErrorBoundary';
import { ChatFindBar } from '../../src/components/ChatFindBar';
import { FolderTrustChip } from '../../src/components/chat/FolderTrustChip';
import { ChatHeader } from '../../src/components/chat/ChatHeader';
import { ChatNotFound } from '../../src/components/ChatNotFound';
import { ChatStatus } from '../../src/components/chat/status/ChatStatus';
import { useChatStatus } from '../../src/components/chat/status/useChatStatus';
import { ComposerArea } from '../../src/components/chat/ComposerArea';
import { SubscribedRows } from '../../src/components/chat/SubscribedRows';
import { MessageActionsHost } from '../../src/components/MessageActions';
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Transcript } from '../../src/components/chat/Transcript';
import { deriveChatTitle } from '../../src/lib/labels';
import { getRoute } from '../../src/config';
import { goHome } from '../../src/lib/goBack';
import { parseSeqParam } from '../../src/lib/chatJump';
import { useChatFind } from '../../src/components/chat/useChatFind';
import { useChatOpen } from '../../src/components/chat/useChatOpen';
import {
  deckOpen,
  shownCards,
  useChatLookup,
  useChatStore,
  useDeckStore,
  useReadEverything,
  waitingCards,
  type Subject,
} from '@patch/client';
import { useLeaveWhenArchivedElsewhere } from '../../src/lib/leaveArchived';
import { useReadAloud } from '../../src/lib/readAloud';
import { useSoundFile } from '../../src/lib/soundFile';
import { useVoiceStore } from '../../src/stores/voiceStore';
import { ChatHostContext } from '../../src/lib/fileLink';
import { useTheme } from '../../src/lib/theme';
import { TabRow } from '../../src/components/workspace/TabRow';
import { WorkspaceHost } from '../../src/components/workspace/WorkspaceHost';
import { showFirstTab, usePaneActive } from '../../src/lib/workspace';
import { useTranscriptRows } from '../../src/components/chat/useTranscriptRows';
import { useTranscriptScroll } from '../../src/components/chat/useTranscriptScroll';

// Chat detail screen (spec/15 § Chat detail): the route shell. Header, status bars, transcript and composer are separate parts.
// Nothing below can draw without a server: apiUrl() throws with no route, and
// it is called during render (view_file cards, attachment URLs). A throw there
// takes the app down and it restart-loops, so an unpaired device never reaches
// the body — it goes to pairing.
export default function ChatDetailScreen(): React.ReactElement {
  const router = useRouter();
  const { chatId } = useLocalSearchParams<{ chatId: string }>();
  if (getRoute() === null) return <Redirect href="/pair" />;
  return (
    <ChatErrorBoundary key={chatId} chatId={chatId} onBack={() => router.replace('/(tabs)/chats')}>
      <ChatDetailGate chatId={chatId} />
    </ChatErrorBoundary>
  );
}

// The chat body mounts only once the chat's row is held, so an archived chat
// opened from a push or a link opens as itself, and an unknown id is a plain
// not-found with no composer or call button to send anything anywhere else.
function ChatDetailGate({ chatId }: { chatId: string }): React.ReactElement {
  const lookup = useChatLookup(chatId);
  const subject = React.useMemo<Subject>(() => ({ kind: 'chat', chatId }), [chatId]);
  // The name is all the workspace asks of the chat: what it streams redraws the chat's tab, never the files.
  const title = useChatStore((s) => {
    const row = s.chats[chatId];
    return row ? deriveChatTitle(row) : 'Chat';
  });
  // Coming to a chat shows the chat, with the files left open in it as tabs beside it.
  React.useLayoutEffect(() => showFirstTab(subject), [subject]);
  if (lookup.phase !== 'found') return <ChatNotFound chatId={chatId} lookup={lookup} />;
  return <WorkspaceHost subject={subject} label={title} first={<ChatTab />} />;
}

function ChatTab(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  // `seq`: opened from a search hit (spec/03 § Chat search), land on that message. `justCreated`: the reveal
  // `newChatRoute` sends us into straight off the send that made this chat exist.
  const params = useLocalSearchParams<{
    chatId: string;
    seq?: string;
    justCreated?: string;
    card?: string;
  }>();
  const chatId = params.chatId;
  const row = useChatStore((s) => s.chats[chatId]);
  useLeaveWhenArchivedElsewhere(chatId, router, '/(tabs)/chats');
  const routerRef = React.useRef(router);
  routerRef.current = router;
  // The hardware/gesture back goes home too, not to the previous screen; behind a file it is the file's.
  const inFront = usePaneActive();
  useFocusEffect(
    React.useCallback(() => {
      if (!inFront) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        // An open card folds first.
        const deck = useDeckStore.getState();
        if (deckOpen(deck.decks[chatId], shownCards(chatId))) {
          deck.fold(chatId);
          return true;
        }
        goHome(routerRef.current);
        return true;
      });
      return () => sub.remove();
    }, [inFront, chatId]),
  );
  // A notification, the bell or the Inbox opened this chat on a card. The param is cleared once taken, so
  // the same link followed again is a new param and opens the card again.
  const openedCard = params.card;
  React.useEffect(() => {
    if (!openedCard) return;
    useDeckStore.getState().openCard(chatId, openedCard);
    routerRef.current.setParams({ card: undefined });
  }, [chatId, openedCard]);

  useChatOpen(chatId, row, inFront);
  const transcript = useTranscriptRows(chatId, row);
  // A live call reads the replies itself, and a reply never cuts off a sound the user started.
  const callLive = useVoiceStore((s) => s.activeSession !== null);
  const soundOn = useSoundFile(
    ({ sound }) => sound?.phase === 'loading' || sound?.phase === 'playing',
  );
  useReadEverything(useReadAloud, chatId, transcript.timeline, callLive || soundOn || !inFront);
  const waiting = React.useMemo(
    () => waitingCards(row, transcript.timeline),
    [row, transcript.timeline],
  );
  const scroll = useTranscriptScroll({
    chatId,
    timeline: transcript.timeline,
    invertedRows: transcript.invertedRows,
    targetSeq: parseSeqParam(params.seq),
    waiting,
    justCreated: params.justCreated === '1',
  });
  // Paging reshapes what sits below the turn: keep the turn the user is paging in view, not the newest end.
  const { onAttemptAt: pageAttempt } = transcript;
  const { jumpToSeq } = scroll;
  const onAttemptAt = React.useCallback(
    (seq: number, index: number, lastSeq: number): void => {
      pageAttempt(seq, index, lastSeq);
      jumpToSeq(seq, false);
    },
    [pageAttempt, jumpToSeq],
  );
  const status = useChatStatus(chatId, row);
  const find = useChatFind(chatId, transcript.timeline, scroll.jumpToSeq);

  // The AI-generated name; until it lands, the folder basename, then "New chat" (spec/04 § Name).
  const title = row ? deriveChatTitle(row) : 'Chat';

  return (
    <ChatHostContext.Provider value={row?.hostId ?? null}>
      <View testID="chat-surface" style={{ flex: 1, backgroundColor: colors.paper }}>
        <ChatHeader chatId={chatId} row={row} title={title} onFind={find.toggle} />
        <TabRow />
        <FolderTrustChip row={row} />
        {find.open ? <ChatFindBar {...find.barProps} /> : null}
        <ChatStatus chatId={chatId} status={status} />
        <SubscribedRows chatId={chatId} />
        {/* Android's root frame pads for the keyboard (RootFrame), so only iOS pads here (spec/15 § Composer). */}
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ChatPreviews chatId={chatId}>
            <Transcript
              chatId={chatId}
              row={row}
              rows={transcript.invertedRows}
              working={transcript.working}
              queuedEntries={transcript.queuedEntries}
              queuedEdit={transcript.queuedEdit}
              onQueuedDraft={transcript.onQueuedDraft}
              onEditQueued={transcript.onEditQueued}
              onAttemptAt={onAttemptAt}
              scroll={scroll}
            />
          </ChatPreviews>
          <ComposerArea chatId={chatId} folder={row?.folder} agents={status.agents} />
        </KeyboardAvoidingView>
        <MessageActionsHost />
        <ArtifactViewerHost chatId={chatId} />
      </View>
    </ChatHostContext.Provider>
  );
}
