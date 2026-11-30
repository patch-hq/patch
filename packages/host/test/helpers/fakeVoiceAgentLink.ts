// A VoiceAgentLink for provider session tests: records what the voice agent's
// tools asked the host for, and answers with fixed text.

import { vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, relayFrom, type VoiceRelayInstructions } from '@patch/wire';
import pino from 'pino';
import { VoiceToolbox } from '../../src/audio/voiceTools.js';
import type {
  SendToChatOutcome,
  StartContext,
  SwitchOutcome,
  VoiceAgentLink,
} from '../../src/audio/voiceAgent.js';

/** A toolbox with no MCP servers and no Patch tool group turned off. */
export function emptyToolbox(): VoiceToolbox {
  return new VoiceToolbox({
    logger: pino({ level: 'silent' }),
    servers: () => [],
    groupsOff: () => [],
    secrets: () => undefined,
  });
}

export const FAKE_START_CONTEXT =
  'THE CHAT AS IT STANDS\nChat: Train times\nUser: what time is my train';

export function fakeVoiceAgentLink(
  opts: {
    startContext?: () => StartContext;
    relay?: () => VoiceRelayInstructions;
    switchChat?: () => Promise<SwitchOutcome>;
    passToAgent?: VoiceAgentLink['passToAgent'];
    sendToChat?: VoiceAgentLink['sendToChat'];
  } = {},
): {
  link: VoiceAgentLink;
  passed: Array<{ sessionId: string; chatId: string; request: string }>;
  calls: string[];
  /** What the call asked to reach the user with after it had ended. */
  afterHangup: Array<{ chatId: string; text: string; deviceId?: string }>;
} {
  const passed: Array<{ sessionId: string; chatId: string; request: string }> = [];
  const calls: string[] = [];
  const afterHangup: Array<{ chatId: string; text: string; deviceId?: string }> = [];
  const link: VoiceAgentLink = {
    startContext: vi.fn(async () =>
      (opts.startContext ?? ((): StartContext => ({ text: FAKE_START_CONTEXT, catchUp: null })))(),
    ),
    relayInstructions: opts.relay ?? (() => relayFrom(DEFAULT_SHARED_SETTINGS)),
    passToAgent: vi.fn((req) => {
      calls.push(`pass:${req.request}`);
      passed.push({ sessionId: req.sessionId, chatId: req.chatId, request: req.request });
      opts.passToAgent?.(req);
    }),
    checkStatus: vi.fn((_sessionId: string, chatId: string) => {
      calls.push(`status:${chatId}`);
      return `status of ${chatId}`;
    }),
    lookBack: vi.fn((chatId: string, query: string) => {
      calls.push(`lookBack:${query}`);
      return `found in ${chatId}: dentist on Tuesday`;
    }),
    listOpenChats: vi.fn(async (chatId: string, offset: number) => {
      calls.push(`open:${chatId}:${offset}`);
      return `open chats from ${offset}`;
    }),
    findChats: vi.fn(async (chatId: string, query: string) => {
      calls.push(`find:${chatId}:${query}`);
      return '"Garden planning" (id c-garden) — working';
    }),
    chatStatus: vi.fn(async (chatId: string, chat: string) => {
      calls.push(`chatStatus:${chatId}:${chat}`);
      return 'Where it stands: drafting';
    }),
    sendToChat: vi.fn(
      opts.sendToChat ??
        (async (req): Promise<SendToChatOutcome> => {
          calls.push(`send:${req.chatId}:${req.chat}:${req.message}`);
          return {
            ok: true,
            name: 'Garden planning',
            queued: false,
            reply: new Promise<string>(() => {}),
          };
        }),
    ),
    recordToolCall: vi.fn((chatId: string, req) => {
      calls.push(`tool:${chatId}:${req.server}__${req.tool}:${JSON.stringify(req.args)}`);
      return (outcome) => {
        calls.push(
          `tool-result:${req.server}__${req.tool}:${outcome.isError ? 'error' : 'ok'}:${outcome.result}`,
        );
      };
    }),
    answerPermission: vi.fn((chatId: string, words: string) => {
      calls.push(`permission:${chatId}:${words}`);
      return false;
    }),
    afterHangup: vi.fn((req) => {
      afterHangup.push({
        chatId: req.chatId,
        text: req.text,
        ...(req.source.kind === 'voice-device' ? { deviceId: req.source.deviceId } : {}),
      });
    }),
    endCall: vi.fn((sessionId: string) => {
      calls.push(`end:${sessionId}`);
    }),
    switchChat: vi.fn(
      opts.switchChat ??
        (async (): Promise<SwitchOutcome> => ({ ok: false, message: 'No chat matches "x".' })),
    ),
  };
  return { link, passed, calls, afterHangup };
}
