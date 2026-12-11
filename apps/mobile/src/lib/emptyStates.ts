// Canonical empty-state copy (spec/15 § Empty states). Every empty surface
// uses ONE pattern — an icon + an upright title + one line of plain-sentence
// helper text (never bare, parenthesised, or bracketed). Centralised here so
// the copy is a single source of truth and its plainness is unit-testable.

interface EmptyStateCopy {
  title: string;
  body: string;
}

export const EMPTY_STATES = {
  chat: {
    title: 'No messages yet',
    body: 'Type below to start the conversation.',
  },
  chats: {
    title: 'No chats yet',
    body: 'Tap + to start one.',
  },
  jobs: {
    title: 'No jobs yet',
    body: 'A job runs a prompt at set times or when a webhook fires. Add one here.',
  },
  devices: {
    title: 'No other devices',
    body: 'Link another device to see it here.',
  },
  secrets: {
    title: 'No secrets yet',
    body: 'Add one here, or set them from the CLI.',
  },
  chatSearch: {
    title: 'No matches',
    body: 'Try a different description of the chat you want.',
  },
  jobSearch: {
    title: 'No matches',
    body: 'Try a different description of the job you want.',
  },
  // The Manager chat's Chats tab (spec/15 § Voice tab (Manager)) with no active chat.
  managerChats: {
    title: 'Nothing running',
    body: 'Active chats appear here, the ones waiting on you first.',
  },
  snoozed: {
    title: 'Nothing snoozed',
    body: 'Snoozed chats wait here until they come back.',
  },
  hidden: { title: 'Nothing hidden', body: 'Hidden chats are listed here.' },
  archived: { title: 'Nothing archived', body: 'Archived chats are listed here.' },
  deleted: { title: 'Nothing deleted', body: 'Deleted chats are listed here.' },
  automations: { title: 'No automations', body: 'Chats started by a job are listed here.' },
  // The Chats tab's state chips (Working, Waiting on you, Failed, Ready) with no chat in that state.
  inState: { title: 'No chats here', body: 'None are in this state right now.' },
  // The Batch view with no batch running (spec/15 § Batch view): the start picker below it.
  batch: {
    title: 'Start a batch',
    body: 'Pick when it checks in.',
  },
  // The Chats tab's needs-attention filter with nothing left in the queue.
  attentionEmpty: {
    title: 'Nothing needs attention',
    body: "You're all caught up.",
  },
  // A host directory with nothing in it (spec/15 § Host files and terminal).
  folder: {
    title: 'Empty folder',
    body: 'There is nothing in this folder.',
  },
} as const satisfies Record<string, EmptyStateCopy>;

/** Title of a chat's empty area while its transcript is still on its way (not an empty state). */
export const CHAT_LOADING_TITLE = 'Loading…';
