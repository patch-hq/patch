import { z } from 'zod';
import * as contract from '../control/contract/index.js';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerVoice(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_call',
    {
      description:
        'Ring the user phone-style (concurrent push + desktop ring; first surface to accept wins). On accept, drops the user into a sustained voice call against the calling chat, which opens with your message as the reason you called. On decline / 30s timeout / all surfaces missed, falls back to a push notification carrying the reason text. When the user has turned agent calls off, nothing rings and the result says so (rang: false). Use sparingly — a call demands attention. Pass chatId to ring on behalf of another chat; otherwise rings for the calling chat.',
      inputSchema: {
        chatId: z.string().min(1).optional(),
        message: z.string().min(1).optional(),
      },
    },
    async (args) =>
      run(contract.placeCall, { body: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_end_call',
    {
      description:
        'Hang up the open voice call on this chat once the conversation is finished. Pass message to say a short goodbye first. Returns ended:false when no call is open. Never end a call while the user is still mid-thought or has asked for something you have not done.',
      inputSchema: {
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to end; defaults to this chat.'),
        message: z.string().min(1).optional(),
      },
    },
    async (args) =>
      run(contract.endCall, { body: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );

  server.registerTool(
    'patch_switch_call',
    {
      description:
        "Move the user's open voice call to another chat, as the voice agent's own switch chat does, when the user asks for it (e.g. 'open the mockups chat and switch the call there'). The call carries on in that chat and its voice agent is told where it is. Returns moved:false when no call is open on this chat. Fails with the reason when the name fits no chat or several, or the chat is on another computer: ask the user which.",
      inputSchema: {
        chat: z.string().min(1).describe('The chat to move the call to: its name or id.'),
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to move; defaults to this chat.'),
      },
    },
    async (args) =>
      run(contract.switchCall, { body: definedOnly({ callerChatId: caller.chatId, ...args }) }),
  );
}
