// How a voice call reaches the account's chats: one lookup, one delivery path, per-call voice, the Manager's voice tools. The Daemon is attached later.

import { sensitiveIn, throwIfSensitive, type Asking } from './permission/asking.js';
import type { ApprovalGate } from './permission/gate.js';
import { bedtimeUse } from './permission/uses.js';
import { archiveCancelledNote, type ArchiveCancelled } from '@patch/wire';
import { prompts } from './promptStore.js';
import type { PlanCredits } from './audio/elevenlabs-usage.js';
import {
  fetchConversationBreakdown,
  fetchConversationCharge,
  fetchPlanCredits,
} from './audio/elevenlabs-usage.js';
import { createChatLookup, MANAGER_CHAT_ID, type ChatEntry } from './audio/chatLookup.js';
import { createChatVoice, type ChatVoice } from './audio/chatVoice.js';
import { createManagerVoiceTools } from './audio/managerVoice.js';
import { createChatDelivery } from './chatDelivery.js';
import type { RemoteHost } from './link/remoteHost.js';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import type { ServerApiClient } from './accountsClient.js';
import type { ServerAsk } from './serverAsk.js';
import type { AudioServerHandle } from './audio/server.js';
import type { Logger } from 'pino';

type VoiceDeps = Parameters<typeof createChatVoice>[0];

export interface ChatVoiceWiringDeps {
  settings: Pick<HostSettings, 'voiceStartMessages'>;
  serverAsk: ServerAsk;
  serverApi: Pick<ServerApiClient, 'request'>;
  peekFromServer: (
    req: { sourceChatId: string; targetChatId: string; limit: number },
    asking: Asking,
  ) => Promise<{ chat_state: unknown }>;
  replyFromServer: (
    req: { sourceChatId: string; targetChatId: string; localId: string },
    asking: Asking,
  ) => Promise<string>;
  sendToViaServer: RemoteHost['sendToViaServer'];
  audioServer: () => AudioServerHandle | undefined;
  /** True while a device has a direct call open on the chat. */
  isDirectCall: (chatId: string) => boolean;
  /** Whether a call's record is still open: its one line waits for it to end. */
  callOpen: (callId: string) => boolean;
  callFromPreviousRun: (callId: string) => boolean;
  /** The direct call whose line is open on a chat, by its call id. */
  directCallOn: (chatId: string) => string | undefined;
  /** End a direct call's record (`patch_end_call`). */
  endDirectCall: (callId: string) => void;
  /** Ask the server to move a call to a chat on any host. */
  switchCall: NonNullable<VoiceDeps['switchCall']>;
  callRecords: NonNullable<VoiceDeps['records']>;
  replies: VoiceDeps['replies'];
  voiceLedger: VoiceDeps['ledger'];
  providerKeys: { get(id: 'elevenlabs'): Promise<string | undefined> };
  notePlanCredits: (plan: PlanCredits) => void;
  publishHost: () => void;
  logger: Logger;
}

export interface ChatVoiceWiring {
  lookup: ReturnType<typeof createChatLookup>;
  chatVoice: ChatVoice;
  managerVoice: ReturnType<typeof createManagerVoiceTools>;
  /** Give the wiring the Daemon and its gate, once, when they are built. */
  attach(daemon: Daemon, gate: ApprovalGate): void;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function createChatVoiceWiring(deps: ChatVoiceWiringDeps): ChatVoiceWiring {
  const { settings, serverAsk, logger } = deps;
  let attached: { daemon: Daemon; gate: ApprovalGate } | undefined;
  const parts = (): { daemon: Daemon; gate: ApprovalGate } => {
    if (!attached) throw new Error('chat voice wiring used before the Daemon was attached');
    return attached;
  };
  const daemon = (): Daemon => parts().daemon;
  // A call's voice is an agent: what it asks of another chat is asked as the chat the call is on.
  const gate: Pick<ApprovalGate, 'withApproval' | 'run'> = {
    withApproval: (chatId, attempt, options) => parts().gate.withApproval(chatId, attempt, options),
    run: (chatId, work, options) => parts().gate.run(chatId, work, options),
  };

  const runningAudio = (): AudioServerHandle => {
    const server = deps.audioServer();
    if (!server) throw new Error('the audio server is not running');
    return server;
  };

  // The whole account, as patch_list_chats lists it: every undeleted chat, with the server's status.
  const accountChatEntries = async (
    callerChatId: string,
    scope: 'all' | 'open',
    asking?: Asking,
  ): Promise<ChatEntry[]> => {
    const account = await serverAsk.accountChats(callerChatId, scope, asking);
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

  const lookup = createChatLookup({
    listChats: (callerChatId, scope) =>
      gate.withApproval(callerChatId, (asking) => accountChatEntries(callerChatId, scope, asking)),
    chatsUnasked: accountChatEntries,
    peekChat: async (chatId, callerChatId) =>
      (
        await gate.withApproval(callerChatId, (asking) =>
          deps.peekFromServer(
            { sourceChatId: callerChatId, targetChatId: chatId, limit: 1 },
            asking,
          ),
        )
      ).chat_state as never,
  });

  const deliver = createChatDelivery({ sendToViaServer: deps.sendToViaServer });

  const chatVoice = createChatVoice({
    replies: deps.replies,
    relayInstructions: () => ({
      handoffAnswer: prompts.text('voice.relay.handoff-answer'),
      chatReply: prompts.text('voice.relay.chat-reply'),
      unprompted: prompts.text('voice.relay.unprompted'),
      failure: prompts.text('voice.relay.failure'),
    }),
    daemon: {
      get voice() {
        return daemon().voice;
      },
      get stateEvent() {
        return daemon().stateEvent;
      },
      get intake() {
        return daemon().intake;
      },
      get permissions() {
        return daemon().permissions;
      },
      get chatState() {
        return daemon().chatState;
      },
    },
    startMessages: () => settings.voiceStartMessages,
    sessionsOnChat: (chatId) => deps.audioServer()?.sessionsOnChat(chatId) ?? [],
    isDirectCall: deps.isDirectCall,
    callOpen: deps.callOpen,
    callFromPreviousRun: deps.callFromPreviousRun,
    directCallOn: deps.directCallOn,
    endDirectCall: deps.endDirectCall,
    endOpenCall: (chatId, goodbye) =>
      deps.audioServer()?.endOpenCall(chatId, goodbye) ?? Promise.resolve(false),
    switchCall: deps.switchCall,
    records: deps.callRecords,
    callOfSession: (sessionId) => deps.audioServer()?.callOfSession(sessionId),
    callRefusal: () => deps.audioServer()?.callRefusal() ?? null,
    sessionById: (sessionId) => deps.audioServer()?.sessionById(sessionId),
    openCallIdsOn: (chatId) => deps.audioServer()?.openCallIdsOn(chatId) ?? [],
    lookup,
    deliver: ({ callerChatId, chatId, message, localId }) =>
      gate.withApproval(callerChatId, (asking) =>
        deliver({ callerChatId, chatId, message, localId, revealTarget: true }, asking),
      ),
    awaitReply: ({ callerChatId, chatId, localId }) =>
      gate.withApproval(callerChatId, (asking) =>
        deps.replyFromServer({ sourceChatId: callerChatId, targetChatId: chatId, localId }, asking),
      ),
    isLocal: (chatId) => daemon().chatState.has(chatId),
    isRestricted: (chatId) => daemon().permissionMode.restrictedNow(chatId),
    gate,
    endCall: (sessionId) => runningAudio().endSession(sessionId),
    retargetCall: (sessionId, chatId) => runningAudio().retargetCall(sessionId, chatId),
    ledger: deps.voiceLedger,
    logger,
    onCosted: deps.publishHost,
    lookupRealCharge: async (conversationId) => {
      const apiKey = await deps.providerKeys.get('elevenlabs');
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
    voicePrompt: () => prompts.text('voice.manager.prompt'),
    managerPrompt: () => prompts.text('agent.manager-prompt'),
    lookup,
    timers: serverAsk.timers,
    screens: (req) => {
      const { use } = bedtimeUse(req);
      const run = () => serverAsk.screens(req);
      return gate.run(MANAGER_CHAT_ID, { uses: use ? [use] : [], value: req, run });
    },
    archiveChat: async (chatId) => {
      // The server knows the owner, whichever host that is, and forwards.
      const ans = await gate.withApproval(MANAGER_CHAT_ID, async (asking) => {
        const answer = await deps.serverApi.request({
          method: 'POST',
          path: `/api/chats/${encodeURIComponent(chatId)}/archive`,
          body: { archived: true },
          chatId: MANAGER_CHAT_ID,
          ...asking,
        });
        throwIfSensitive(sensitiveIn(answer));
        return answer;
      });
      if (ans.status < 200 || ans.status >= 300) {
        throw new Error(`The Patch server refused to archive the chat (status ${ans.status}).`);
      }
      return archiveCancelledNote(
        (ans.body as { cancelled?: ArchiveCancelled } | undefined)?.cancelled,
      );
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
    attach(d, itsGate) {
      if (attached) throw new Error('chat voice wiring: Daemon attached twice');
      attached = { daemon: d, gate: itsGate };
    },
  };
}
