import { z } from 'zod';
import { DecisionCardsInput, FEATURE_OFFER_KEYS } from '@patch/wire';
import * as contract from '@patch/wire/control';
import { definedOnly, type ToolCtx } from './ctx.js';

export function registerDecisions(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_decide',
    {
      _meta: {
        blurb:
          'Posts up to ten decision or answer cards the user can settle later without blocking the turn.',
      },
      description:
        "Put decisions, approvals and findings to the user as cards they settle when they get to them. Use it for ANYTHING you need from the user that they will not answer within the minute — never ask in prose, and use AskUserQuestion only for a quick question while they are plainly in the chat (it blocks and expires). Posting does not block: carry on with whatever does not depend on the answer. Each card is pinned on the chat until the user acts, so it must stand on its own an hour later with nothing else on screen. One decision per card (post several at once, up to 10). kind: 'yesno' (two buttons, one tap; set labels, e.g. ['Approve','Reject'] or ['Send',\"Don't send\"]), 'choice' (options, one tap; multi:true lets them pick several), 'text' (they type the answer), 'answer' (a finding or result to acknowledge, not a question), 'todo' (a list the user ticks off item by item: pass items, one line each; each tick reaches you as it happens as a '[Ticked]' turn). Only for something the user does away from this chat that you cannot detect. A question is never a todo. If you can detect it, set a watch as well and withdraw the card when you see it done. 'form' (several questions the user answers together on one card, such as the fields of a form you are filling in for them: pass questions, each with kind 'yesno', 'choice' (options; multi:true to pick several), 'text' or 'number', and the question in one line; the user can send with only some answered, and the answer lists each question with its answer under 'Answers:', one left blank as 'Not answered', which is not a no). Use separate cards when each question is its own decision. title is the question itself ('Send this to Mum?'), never 'What do you think?'. context is only what they need to decide — short, no history of how you got here. To approve something you wrote (a message, an email, a reply), put the actual text in draft with a label naming where it goes ('WhatsApp to Mum'); they can edit it before approving, and you must use their edited text. images are files in the chat folder, shown large on the card. refs are links (url, a path in the chat folder, or a Pad id) so PR numbers and file names stay out of the context. To ask for a review of a Pad, post a 'text' card with the Pad in refs. The user can change the Pad and press Send, or answer with a note; either settles the card. The answer arrives as a user turn starting '[Decision] <title>' or '[Answer] <title>' that restates the card, with any edited draft and note. A dismissed card, or an answer card acknowledged without a reply, sends you NOTHING — check patch_decisions if it matters. It pushes to the user and keeps the chat out of Hidden/Archived while cards are open.",
      inputSchema: { cards: DecisionCardsInput },
    },
    async ({ cards }) => run(contract.decide, { body: { cards } }),
  );

  server.registerTool(
    'patch_decisions',
    {
      _meta: {
        blurb: 'Lists this chat’s decision cards and how each was settled, or withdraws open ones.',
      },
      description:
        "List this chat's decision cards (newest first) with their status: open, answered, acknowledged, dismissed or withdrawn, and the answer you were sent. Pass withdraw with card ids to take back open cards that no longer apply (the situation changed, you found the answer yourself), or item ids to take back single items. Withdraw the card when you have enough. The user sees them go.",
      inputSchema: { withdraw: z.array(z.string().min(1)).max(50).optional() },
    },
    async ({ withdraw }) =>
      run(contract.decisions, {
        body: definedOnly({ withdraw }),
      }),
  );

  server.registerTool(
    'patch_offer_feature',
    {
      _meta: {
        blurb:
          'Asks the user whether to enable a feature that is off, such as agents calling them, as a card they can accept.',
      },
      description:
        "Offer to switch on a Patch feature the user has turned off, when you need it for what they asked. It posts a card in this chat — the feature's question, your reason as its context, Turn on / Not now — and does not block. Only the user can switch it on: Turn on does it for the account and your answer arrives as a '[Decision]' turn like any patch_decide card; Not now arrives the same way. Use it when a tool tells you its feature is off (e.g. patch_call returning rang:false because agent calls are off), and only once per need — do not repeat an offer the user said Not now to. reason is one or two sentences on what it would let you do for them now. Returns alreadyOn:true and posts nothing when the feature is on. Features: agentCalls (patch_call can ring the user).",
      inputSchema: {
        feature: z.enum(FEATURE_OFFER_KEYS),
        reason: z.string().min(1),
      },
    },
    async ({ feature, reason }) => run(contract.offerFeature, { body: { feature, reason } }),
  );
}
