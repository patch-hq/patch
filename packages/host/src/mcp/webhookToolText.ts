// The words of the webhook tools (spec/08 § Webhook tools): what each tool is
// for and what each argument means, in one place so they are easy to edit.
// Names and argument types are in `webhooks.ts`; this file holds only prose.

export const WEBHOOK_TOOL_TEXT = {
  patch_webhooks: {
    description: 'List every webhook, with its groups and how many requests it took today.',
    params: {
      group: 'Only webhooks in this group.',
    },
  },
  patch_webhook_get: {
    description:
      'One webhook in full: sender, URL, how requests are checked, groups, the last request it turned away and why, and the jobs and chats listening to it.',
    params: {
      webhook: 'Webhook name.',
      show_secret:
        'Always refused: an existing secret is shown only to the person, in the app. To get a new one, use patch_webhook_rotate_secret.',
    },
  },
  patch_webhook_create: {
    description: 'Make a new webhook. Returns the URL and secret.',
    params: {
      name: 'What sends to it, e.g. "Phone".',
      sender:
        'A preset (GitHub, GitLab, Home Assistant, Linear, Notion, Slack, Standard Webhooks, Stripe, Svix, Telegram, Todoist), "bearer", "none" or "other". Sets how requests are checked.',
      secret:
        "The sender's own secret, for senders that make it themselves (Stripe's whsec_…, Linear). Omitted: Patch makes one.",
      check:
        'Only with sender "other": how a request proves it is genuine. A token in a header, query or body field, or an HMAC signature (header, hash, encoding, signed text, timestamp tolerance).',
      handshake:
        'Only with sender "other": for senders that verify the receiver first (an echo reply, or saving the secret they offer).',
      groups: 'Groups to put it in.',
    },
  },
  patch_webhook_update: {
    description: 'Change a webhook. A new check applies from the next request.',
    params: {
      webhook: 'Webhook name.',
      name: 'New name.',
      sender: 'New sender.',
      secret:
        "Replace the secret with the sender's own. To make a new one, use patch_webhook_rotate_secret.",
      check: 'Only with sender "other": the new check.',
      handshake: 'Only with sender "other": the new handshake, or null to remove it.',
    },
  },
  patch_webhook_rotate_secret: {
    description: "Replace a webhook's secret with a new one and return it.",
    params: {
      webhook: 'Webhook name.',
      keep_old_for:
        'How long the old secret still works, so the sender can be updated without losing requests: "none", "1h", "24h" or "7d". Default "none".',
    },
  },
  patch_webhook_end_previous_secret: {
    description: 'Stop accepting the old secret now, before its overlap runs out.',
    params: {
      webhook: 'Webhook name.',
    },
  },
  patch_webhook_delete: {
    description: 'Delete a webhook. Its URL stops working and everything listening to it is told.',
    params: {
      webhook: 'Webhook name.',
    },
  },
  patch_webhook_groups: {
    description: 'List the groups and the webhooks in each.',
    params: {},
  },
  patch_webhook_group_create: {
    description: 'Make a group. A webhook can be in any number of groups.',
    params: {
      name: 'Group name, e.g. "Personal messages".',
      webhooks: 'Webhooks to put in it.',
    },
  },
  patch_webhook_group_rename: {
    description: 'Rename a group. Its webhooks and subscriptions stay.',
    params: {
      group: 'Group name.',
      name: 'New name.',
    },
  },
  patch_webhook_group_delete: {
    description: 'Delete a group. Its webhooks stay; subscriptions to the group end.',
    params: {
      group: 'Group name.',
    },
  },
  patch_webhook_group_add: {
    description: 'Put webhooks in a group.',
    params: {
      group: 'Group name.',
      webhooks: 'Webhook names.',
    },
  },
  patch_webhook_group_remove: {
    description: 'Take webhooks out of a group.',
    params: {
      group: 'Group name.',
      webhooks: 'Webhook names.',
    },
  },
  patch_webhook_requests: {
    description:
      'Read requests newest first, with the total that match and a cursor for the next page. Bodies are cut short; use patch_webhook_request for one in full.',
    params: {
      webhook: 'Webhook name.',
      group: 'Group name: requests from all its webhooks.',
      filter: 'JSONata over {payload, headers, now}. Only matching requests.',
      since: 'ISO time. Only requests after it.',
      last: 'Just the most recent N. Replaces limit and cursor.',
      limit: 'Page size. Default 20, most 100.',
      cursor: 'From the previous page.',
    },
  },
  patch_webhook_request: {
    description:
      'One request in full: headers, body, when it arrived, whether it was accepted, and if not, why (missing, mismatch, stale, malformed, no secret) with the signature it got and the one it expected.',
    params: {
      id: 'Request id.',
    },
  },
  patch_subscribe: {
    description:
      'Wake this chat with each matching request. Asks the user to allow it unless this chat has access. Lasts until you unsubscribe.',
    params: {
      webhook: 'Webhook name.',
      group: 'Group name.',
      filter: 'JSONata over {payload, headers, now}. True means wake.',
      description: 'One line saying what you are waiting for. Shown on the chat and on each wake.',
    },
  },
  patch_subscription_update: {
    description: 'Change a subscription.',
    params: {
      subscription: 'Subscription id.',
      filter: 'New filter.',
      description: 'New description.',
    },
  },
  patch_subscriptions: {
    description: "List this chat's subscriptions.",
    params: {},
  },
  patch_unsubscribe: {
    description: 'End a subscription. Call it when you no longer need to be woken.',
    params: {
      subscription: 'Subscription id.',
    },
  },
} as const;
