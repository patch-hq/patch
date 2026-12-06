// How a voice call reaches the account's chats (spec/07 § The voice agent and
// the chat's agent): one chat lookup for every call, one delivery path, the
// per-call chat voice and the Manager's voice tools. The Daemon is built after
// these, so it is given once with `attach`.

import type { PlanCredits } from './audio/elevenlabs-usage.js';
import {
  fetchConversationBreakdown,
  fetchConversationCharge,
  fetchPlanCredits,
} from './audio/elevenlabs-usage.js';
import { createChatLookup, MANAGER_CHAT_ID, type ChatEntry } from './audio/chatLookup.js';
import { createChatVoice, type ChatVoice } from './audio/chatVoice.js';
import { createManagerVoiceTools } from './audio/managerVoice.js';
import { createChatDelivery, type ChatDeliveryDeps } from './chatDelivery.js';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import type { ServerApiClient } from './accountsClient.js';
import type { ServerAsk } from './serverAsk.js';
import type { AudioServerHandle } from './audio/server.js';
import type { Logger } from 'pino';

type VoiceDeps = Parameters<typeof createChatVoice>[0];

export interface ChatVoiceWiringDeps {
  settings: Pick<
    HostSettings,
    'voiceRelay' | 'voiceStartMessages' | 'managerVoicePrompt' | 'managerPrompt' | 'runsManager'
  >;
  serverAsk: ServerAsk;
  serverApi: Pick<ServerApiClient, 'request'>;
  peekFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit: number;
  }) => Promise<{ chat_state: unknown }>;
  replyFromServer: (req: {
    sourceChatId: string;
    targetChatId: string;
    localId: string;
  }) => Promise<string>;
  sendToRemoteChat: NonNullable<ChatDeliveryDeps['sendToRemoteChat']>;
  emit: NonNullable<ChatDeliveryDeps['emitWire']>;
  audioServer: () => AudioServerHandle | undefined;
  replies: VoiceDeps['replies'];
  voiceLedger: VoiceDeps['ledger'];
  providerKeys: { get(id: string): string | undefined };
  notePlanCredits: (plan: PlanCredits) => void;
  publishHost: () => void;
  logger: Logger;
}

export interface ChatVoiceWiring {
  lookup: ReturnType<typeof createChatLookup>;
  chatVoice: ChatVoice;
  managerVoice: ReturnType<typeof createManagerVoiceTools>;
  /** Give the wiring the Daemon, once, when it is built. */
  attach(daemon: Daemon): void;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function createChatVoiceWiring(deps: ChatVoiceWiringDeps): ChatVoiceWiring {
  const { settings, serverAsk, logger } = deps;
  let attached: Daemon | undefined;
  const daemon = (): Daemon => {
    if (!attached) throw new Error('chat voice wiring used before the Daemon was attached');
    return attached;
  };

  const runningAudio = (): AudioServerHandle => {
    const server = deps.audioServer();
    if (!server) throw new Error('the audio server is not running');
    return server;
  };

  // The whole account, as patch_list_chats lists it: a list missing other
  // hosts' chats would read as "there is no such chat". Every chat that is not
  // deleted, labelled; the status is the server's (spec/12 § Chat status).
  const accountChatEntries = async (
    callerChatId: string,
    scope: 'all' | 'open',
  ): Promise<ChatEntry[]> => {
    const account = await serverAsk.accountChats(callerChatId, scope);
    return account.map((e) => {
      const chatStatus = e['chatStatus'];
      const state =
        chatStatus !== null && typeof chatStatus === 'object'
          ? str((chatStatus as Record<string, unknown>)['state'])
          : undefined;
      const lastUpdated = e['lastUpdated'];
      return {
        chatId: e.chatId,
        name: str(e['name']) ?? null,
        folder: str(e['folder']) ?? '',
        status: str(e['status']) ?? 'active',
        hidden: e['hidden'] === true,
        snoozed: e['snoozed'] === true,
        job: e['job'] === true,
        ...(state !== undefined ? { chatStatus: state } : {}),
        ...(typeof lastUpdated === 'number' ? { lastUpdated } : {}),
      };
    });
  };

  // One lookup for every call, the Manager's and an ordinary chat's. The one
  // list of open chats is the server registry's `open` scope.
  const lookup = createChatLookup({
    listChats: (callerChatId) => accountChatEntries(callerChatId, 'all'),
    listOpenChats: (callerChatId) => accountChatEntries(callerChatId, 'open'),
    peekChat: async (chatId, callerChatId) =>
      (await deps.peekFromServer({ sourceChatId: callerChatId, targetChatId: chatId, limit: 1 }))
        .chat_state as never,
  });

  // Every call sends to other chats as `patch_send_to` does and reads the
  // replies from the server's record, so a chat on any host answers into it.
  const deliver = createChatDelivery({
    daemon: {
      admission: { submitInput: (req) => daemon().admission.submitInput(req) },
      get chatState() {
        return daemon().chatState;
      },
    },
    runsManager: () => settings.runsManager,
    sendToRemoteChat: deps.sendToRemoteChat,
    emitWire: deps.emit,
  });

  const chatVoice = createChatVoice({
    replies: deps.replies,
    relayInstructions: () => settings.voiceRelay,
    daemon: {
      get voice() {
        return daemon().voice;
      },
      get stateEvent() {
        return daemon().stateEvent;
      },
      get pump() {
        return daemon().pump;
      },
      get permissions() {
        return daemon().permissions;
      },
    },
    startMessages: () => settings.voiceStartMessages,
    sessionsOnChat: (chatId) => deps.audioServer()?.sessionsOnChat(chatId) ?? [],
    sessionById: (sessionId) => deps.audioServer()?.sessionById(sessionId),
    lookup,
    deliver: ({ callerChatId, chatId, message, localId }) =>
      deliver({ callerChatId, chatId, message, localId, revealTarget: true }),
    awaitReply: ({ callerChatId, chatId, localId }) =>
      deps.replyFromServer({ sourceChatId: callerChatId, targetChatId: chatId, localId }),
    isLocal: (chatId) => daemon().chatState.has(chatId),
    endCall: (sessionId) => runningAudio().endSession(sessionId),
    retargetCall: (sessionId, chatId) => runningAudio().retargetCall(sessionId, chatId),
    ledger: deps.voiceLedger,
    logger,
    onCosted: deps.publishHost,
    lookupRealCharge: async (conversationId) => {
      const apiKey = deps.providerKeys.get('elevenlabs');
      if (!apiKey)
        throw new Error(
          'The account has no ElevenLabs key. Set it in Settings → Connected services.',
        );
      const charge = await fetchConversationCharge({ apiKey }, conversationId);
      try {
        const breakdown = await fetchConversationBreakdown({ apiKey }, conversationId);
        logger.info({ conversationId, breakdown }, 'voice: ElevenLabs charge breakdown');
      } catch (err) {
        logger.error(
          { conversationId, err: (err as Error).message },
          'voice: could not read the ElevenLabs charge breakdown',
        );
      }
      let plan: PlanCredits | undefined;
      let leftError: string | undefined;
      try {
        plan = await fetchPlanCredits({ apiKey });
        deps.notePlanCredits(plan);
      } catch (err) {
        leftError = (err as Error).message;
        logger.error({ err: leftError }, 'voice: could not read ElevenLabs credits left');
      }
      return {
        credits: charge.credits,
        usd: plan?.usageBilled ? charge.usd : null,
        creditsLeft: plan ? plan.left : null,
        ...(leftError ? { leftError } : {}),
      };
    },
  });

  const managerVoice = createManagerVoiceTools({
    logger: logger.child({ component: 'manager-voice' }),
    voicePrompt: () => settings.managerVoicePrompt,
    managerPrompt: () => settings.managerPrompt,
    lookup,
    timers: serverAsk.timers,
    screens: serverAsk.screens,
    archiveChat: async (chatId) => {
      if (daemon().chatState.has(chatId)) {
        await daemon().lifecycle.setArchived(chatId, true);
        return;
      }
      // Another host's chat: the server knows the owner and forwards.
      const ans = await deps.serverApi.request({
        method: 'POST',
        path: `/api/chats/${encodeURIComponent(chatId)}/archive`,
        body: { archived: true },
      });
      if (ans.status < 200 || ans.status >= 300) {
        throw new Error(`The Patch server refused to archive the chat (status ${ans.status}).`);
      }
    },
    recordNote: (line) => {
      try {
        daemon().voice.recordCallNote(MANAGER_CHAT_ID, line);
      } catch (err) {
        logger.error(
          { err: (err as Error).message },
          'manager voice: could not write into the Manager chat',
        );
      }
    },
  });

  return {
    lookup,
    chatVoice,
    managerVoice,
    attach(d) {
      if (attached) throw new Error('chat voice wiring: Daemon attached twice');
      attached = d;
    },
  };
}
