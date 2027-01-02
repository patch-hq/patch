import { z } from 'zod';
import { PostDecisionInput } from '@patch/wire';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerVoice(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_call',
    {
      _meta: {
        blurb:
          'Rings the user phone-style, dropping them into a voice call against this chat on accept.',
      },
      description:
        'Ring the user phone-style (concurrent push + desktop ring; first surface to accept wins). On accept, drops the user into a sustained voice call against the calling chat, which opens with your message as the reason you called. Unanswered after 30s or with every surface offline, it falls back to a push notification carrying the reason text. When the user has turned agent calls off, nothing rings and the result says so (rang: false); you may then offer to turn them on with patch_offer_feature. Declined or unanswered, you are told in a later [call] turn. patch_end_call cancels a call that is still ringing. Use sparingly — a call demands attention. Pass chatId to ring on behalf of another chat; otherwise rings for the calling chat.',
      inputSchema: {
        chatId: z.string().min(1).optional(),
        message: z
          .string()
          .trim()
          .min(1)
          .describe('Why you are calling: shown while it rings, and what the call opens with.'),
      },
    },
    async (args) => run(contract.placeCall, { body: definedOnly({ ...args }) }),
  );

  server.registerTool(
    'patch_end_call',
    {
      _meta: {
        blurb:
          'Hangs up the voice call on this chat, open or still ringing, with an optional spoken goodbye.',
      },
      description:
        'Hang up the open voice call on this chat once the conversation is finished. Pass message to say a short goodbye first. Also cancels a patch_call that is still ringing. Returns ended:false when there is no call. Never end a call while the user is still mid-thought or has asked for something you have not done.',
      inputSchema: {
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to end; defaults to this chat.'),
        message: z.string().min(1).optional(),
      },
    },
    async (args) => run(contract.endCall, { body: definedOnly({ ...args }) }),
  );

  server.registerTool(
    'patch_switch_call',
    {
      _meta: {
        blurb:
          "Moves the user's open voice call to another chat, by name or id, with an optional note for that chat.",
      },
      description:
        "Move the user's open voice call to another chat, as the voice agent's own switch chat does, when the user asks for it (e.g. 'open the mockups chat and switch the call there'). The call carries on in that chat exactly as if the user had opened it. Returns moved:false only when no call is open on this chat. Fails with the reason, leaving the call where it is, when the name fits no chat or several (ask the user which) or the chat's computer is offline (tell the user). Both chats get a line saying the call moved. To tell the new chat something as the call arrives (e.g. the user finished a task and wants the manager told), put it in message: it is delivered there as the user's own note and that chat's agent acts on it. With no message that chat's agent is not woken: it only sees a line that the call arrived, with its next turn.",
      inputSchema: {
        chat: z.string().min(1).describe('The chat to move the call to: its name or id.'),
        message: z
          .string()
          .min(1)
          .optional()
          .describe("Optional note for the chat the call moves to, delivered as the user's own."),
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to move; defaults to this chat.'),
      },
    },
    async (args) => run(contract.switchCall, { body: definedOnly({ ...args }) }),
  );

  server.registerTool(
    'patch_post',
    {
      _meta: {
        blurb: 'Posts a result or a request to the app that sent this chat an item.',
      },
      description:
        'Post to the app an item came from: only for a chat that was sent a message \'About "…" in <app> (item …)\'. The user sees your posts there, in a list of tasks, days later and without this chat. Do not post progress. Write each part for someone who has forgotten what this is: plain words, no bare ticket or PR numbers, error codes or file names. Their answer arrives here as a message. Returns { id }.',
      inputSchema: {
        item: z
          .string()
          .min(1)
          .optional()
          .describe(
            'The item, as the message named it. May be left out when this chat has only one.',
          ),
        about: z
          .string()
          .min(1)
          .max(400)
          .describe('What this is: the job in plain words, for someone who has forgotten it.'),
        happened: z
          .string()
          .min(1)
          .max(2000)
          .describe('What happened: the result or the problem, with what they need to decide.'),
        context: z
          .string()
          .min(1)
          .max(10_000)
          .optional()
          .describe('Background they may want, kept folded away.'),
        needs: z
          .string()
          .min(1)
          .max(600)
          .nullable()
          .optional()
          .describe('The one thing they are asked to do, or null when nothing is needed.'),
        decisions: z
          .array(PostDecisionInput)
          .min(1)
          .max(10)
          .optional()
          .describe(
            'What they have to decide, one entry for each separate decision: its question and, when there are set answers, 2 to 8 options to choose from. Their answers arrive together, once all are given.',
          ),
        link: z
          .string()
          .optional()
          .describe('The web address of what to look at: the design, product or page.'),
      },
    },
    async (args) => run(contract.appPost, { body: definedOnly({ ...args }) }),
  );

  server.registerTool(
    'patch_play_audio',
    {
      _meta: {
        blurb:
          "Plays an audio file (a path on this computer or a URL) into the user's open voice call, after what the voice is saying.",
      },
      description:
        "Play an audio file into the user's open voice call, right after whatever the voice is saying, and return once they have heard it (played:false if they spoke over it or no call is open). Use it to let the user compare sounds hands-free: say 'option one' (a spoken line first, then this), play it, then 'option two', play that, and let them answer by voice ('play two again'). source is an absolute file path on this computer or a public https URL; any common audio format, up to 2 minutes. Nothing is stored. Not for music or long audio: the call is the user's attention.",
      inputSchema: {
        source: z
          .string()
          .min(1)
          .describe('Absolute path of an audio file on this computer, or a public https URL.'),
        chatId: z
          .string()
          .min(1)
          .optional()
          .describe('Chat whose call to play into; defaults to this chat.'),
      },
    },
    async (args) => run(contract.playCallAudio, { body: definedOnly({ ...args }) }),
  );
}
