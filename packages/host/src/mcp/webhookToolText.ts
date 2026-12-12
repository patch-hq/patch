// The words of the webhook tools (spec/08 § Webhook tools): what each tool is
// for and what each argument means, in one place so they are easy to edit.
// Names and argument names are in `webhooks.ts`; this file holds only prose.

export const WEBHOOK_TOOL_TEXT = {
  patch_webhooks: {
    description:
      'List every webhook, with its groups and how many requests it took today. Anyone can call this.',
    params: { group: 'Only webhooks in this group.' },
  },
  patch_webhook_get: {
    description:
      'One webhook in full: sender, URL, groups, and the jobs and chats listening to it. The secret is included only for chats on the access list.',
    params: { webhook: 'Webhook name.' },
  },
  patch_webhook_create: {
    description: 'Make a new webhook. Returns the URL and secret to give to whatever sends to it.',
    params: {
      name: 'What sends to it, e.g. "Phone".',
      sender:
        'A preset (GitHub, Stripe, Telegram…), "bearer" or "other". Sets how requests are checked.',
      groups: 'Groups to put it in.',
    },
  },
  patch_webhook_update: {
    description: 'Rename a webhook or change its sender.',
    params: { webhook: 'Webhook name.', name: 'New name.', sender: 'New sender.' },
  },
  patch_webhook_rotate_secret: {
    description:
      "Replace a webhook's secret. The old one can keep working for a while so the sender can be updated without losing requests.",
    params: {
      webhook: 'Webhook name.',
      keep_old_for: '"none", "1h", "24h" or "7d". Default "none".',
    },
  },
  patch_webhook_delete: {
    description: 'Delete a webhook. Its URL stops working and everything listening to it is told.',
    params: { webhook: 'Webhook name.' },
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
    description: 'Rename a group.',
    params: { group: 'Group name.', name: 'New name.' },
  },
  patch_webhook_group_delete: {
    description: 'Delete a group. Its webhooks stay; subscriptions to the group end.',
    params: { group: 'Group name.' },
  },
  patch_webhook_group_add: {
    description: 'Put webhooks in a group.',
    params: { group: 'Group name.', webhooks: 'Webhook names.' },
  },
  patch_webhook_group_remove: {
    description: 'Take webhooks out of a group.',
    params: { group: 'Group name.', webhooks: 'Webhook names.' },
  },
  patch_webhook_requests: {
    description:
      'Read the requests a webhook or group has received, newest first. Bodies are cut short; use patch_webhook_request for one in full. Returns the total that match and a cursor for the next page.',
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
      'One request in full: headers, body, when it arrived, and whether it was accepted.',
    params: { id: 'Request id.' },
  },
  patch_subscribe: {
    description:
      'Wake this chat when a webhook or group receives a request that matches the filter. Asks the user to allow it unless this chat is on the access list. Lasts until you unsubscribe.',
    params: {
      webhook: 'Webhook name.',
      group: 'Group name.',
      filter: 'JSONata over {payload, headers, now}. True means wake.',
      description: 'One line saying what you are waiting for. Shown on the chat and on each wake.',
    },
  },
  patch_subscription_update: {
    description: "Change a subscription's filter or description.",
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
    params: { subscription: 'Subscription id.' },
  },
} as const;
