// Notes added to a chat (BUILD-PLAN § 1, group "Notes added to a chat"): the labelled blocks Patch
// puts at the front of an agent's next turn. Each entry is the note's body; the label it appears
// under is `noteLabel`. Wording is carried across unchanged from the host builders; the golden
// prompts prove it.

import { sentToAll } from './sent.js';
import type { PromptEntry } from './types.js';

const note = (
  e: Pick<PromptEntry, 'id' | 'title' | 'default'> & Partial<PromptEntry>,
): PromptEntry => ({
  group: 'Notes added to a chat',
  readBy: 'Read by the chat agent, at the front of its next turn',
  slots: [],
  sentTo: sentToAll(),
  owner: 'patch',
  ...e,
});

export const NOTE_ENTRIES: readonly PromptEntry[] = [
  note({
    id: 'note.todo-list-updated',
    title: 'Note: the user edited the task list',
    noteLabel: { text: 'Todo list updated' },
    default: `The user edited this chat's task list. It is now, in order:
{items}
This replaces your own list. Call TodoWrite with exactly these items and statuses before continuing, then work the list as usual.`,
    slots: [{ name: 'items', meaning: 'the numbered items with their status', required: true }],
  }),
  note({
    id: 'note.todo-list-emptied',
    title: 'Note: the user emptied the task list',
    noteLabel: { text: 'Todo list updated' },
    default: `The user emptied this chat's task list. Call TodoWrite with an empty list to match, then continue.`,
  }),
  note({
    id: 'note.todo-fired',
    title: 'Note: a task list item fired',
    noteLabel: { text: 'Todo item fired' },
    default: `This turn was fired from this chat's task list, from the item {item} — an item on your own TodoWrite list. Call TodoWrite to mark it in_progress now, and again to mark it completed the moment it is genuinely done; the list does not advance past it until you do. If you cannot finish it, leave it incomplete and say what you need.`,
    slots: [{ name: 'item', meaning: 'the item text, quoted', required: true }],
  }),
  note({
    id: 'note.goal-set',
    title: 'Note: a goal was set',
    noteLabel: { text: 'Goal set' },
    default: `A goal has been set on this chat: {goal}
Keep working until this condition is met. When this chat stops, the host checks it and will send you back if it is not yet satisfied. If it can never be met, say so plainly.`,
    slots: [{ name: 'goal', meaning: 'the goal text', required: true }],
  }),
  note({
    id: 'note.goal-cleared',
    title: 'Note: the goal was cleared',
    noteLabel: { text: 'Goal cleared' },
    default: `This chat's goal has been cleared: there is no longer a condition to meet, and nothing is evaluating your work against one.`,
  }),
  note({
    id: 'note.goal-reminder',
    title: 'Note: reminder of the goal',
    noteLabel: { text: 'Reminder' },
    default: `Reminder: this chat's goal is still active and not yet met: {goal}
Keep working towards it.`,
    slots: [{ name: 'goal', meaning: 'the goal text', required: true }],
  }),
  note({
    id: 'note.periodic-reminder',
    title: "Note: the chat's own reminder",
    noteLabel: { text: 'Reminder' },
    default: `Reminder set on this chat by the user, repeated periodically:
{reminder}`,
    slots: [{ name: 'reminder', meaning: 'the reminder text the user wrote', required: true }],
  }),
  note({
    id: 'note.hidden',
    title: 'Note: the chat was hidden',
    noteLabel: { text: 'Hidden' },
    default: `This chat is now in hidden mode: the user has moved it out of their chat list. You are still running and nothing about the task changes, but they are not watching. Use patch_ask_human if you need them, or patch_surface for something worth seeing; either brings the chat back into the list.`,
  }),
  note({
    id: 'note.shown',
    title: 'Note: the chat is no longer hidden',
    noteLabel: { text: 'Hidden' },
    default: `This chat is no longer in hidden mode: it is back in the user's chat list and they may be reading along.`,
  }),
  note({
    id: 'note.voice-handoff',
    title: 'Note: a request relayed from a voice call',
    noteLabel: { text: 'Voice hand-off' },
    default: `This turn is a request spoken on a voice call and relayed to you by the call's voice. Do exactly what it asks and nothing more: do not resume, continue or report on any other work you have in progress, and do not start anything else. Reply in a sentence or two that reads well aloud, with no formatting. If it asks about something you are mid-way through, say where it stands.`,
  }),
  note({
    id: 'note.hook-advice',
    title: 'Note: advice from agent_response hooks',
    noteLabel: { text: 'Hook advice' },
    default: `One or more agent_response hooks advised on your last reply (they did not block it):

{hooks}`,
    slots: [{ name: 'hooks', meaning: 'one entry per hook, each with its advice', required: true }],
  }),
  note({
    id: 'note.hook-failed',
    title: 'Note: agent_response hooks that failed',
    noteLabel: { text: 'Hook failed' },
    default: `One or more agent_response hooks could not be run on your last reply (never resubmitted — nothing to redo):

{hooks}`,
    slots: [
      { name: 'hooks', meaning: 'one entry per hook, each with its failure', required: true },
    ],
  }),
  note({
    id: 'note.mcp-restored.one',
    title: 'Note: an MCP server came back',
    readBy: 'Read by the chat agent at the next tool boundary after an MCP server reconnects',
    default: `MCP server {names} failed to start earlier and is now connected: the tools is available again.`,
    slots: [{ name: 'names', meaning: 'the server that reconnected', required: true }],
  }),
  note({
    id: 'note.mcp-restored.many',
    title: 'Note: several MCP servers came back',
    readBy: 'Read by the chat agent at the next tool boundary after MCP servers reconnect',
    default: `MCP servers {names} failed to start earlier and are now connected: the tools are available again.`,
    slots: [
      { name: 'names', meaning: 'the servers that reconnected, comma separated', required: true },
    ],
  }),
  note({
    id: 'note.manager-finished',
    title: 'Note: a chat finished (to the Manager)',
    readBy: 'Read by the Manager when a chat it is watching finishes',
    noteLabel: { text: 'Finished · ', prefix: true },
    default: `Chat: {chat}
Host: {host}
Folder: {folder}
Link: patch://chats/{chat}
Last reply sent: {replied}
The user last wrote to it: {wrote}

Last reply:
{reply}`,
    slots: [
      { name: 'chat', meaning: 'the chat id', required: true },
      { name: 'host', meaning: 'the host it runs on', required: true },
      { name: 'folder', meaning: 'its working folder', required: true },
      { name: 'replied', meaning: 'when its last reply was sent, spoken', required: true },
      { name: 'wrote', meaning: 'when the user last sent it a message, spoken', required: true },
      { name: 'reply', meaning: 'its last reply', required: true },
    ],
  }),
  note({
    id: 'note.handoff',
    title: 'Note: a fresh session of a special thread',
    readBy: 'Read by a special thread (the Manager) when its session starts afresh',
    noteLabel: { text: 'Handoff' },
    default: `This is a fresh session of the {thread} thread. The last {count} messages of its conversation follow, as Patch recorded them; older ones are in its history.

{conversation}`,
    slots: [
      { name: 'thread', meaning: 'the thread name', required: true },
      { name: 'count', meaning: 'how many messages follow', required: true },
      { name: 'conversation', meaning: 'the recent messages, quoted', required: true },
    ],
  }),
  note({
    id: 'note.open-chats',
    title: 'Note: the open chats (to the Manager)',
    readBy: 'Read by the Manager at the start of a fresh session',
    noteLabel: { text: 'Open chats' },
    default: `{roster}`,
    slots: [{ name: 'roster', meaning: 'every chat that is open', required: true }],
  }),
  note({
    id: 'note.skill-rerun',
    title: 'Note: a skill run a second time',
    noteLabel: { text: 'Skill /', prefix: true },
    default: `You were already given /{skill} earlier in this chat. This is its current content on disk; follow it in place of the earlier version.

{content}`,
    slots: [
      { name: 'skill', meaning: 'the skill name', required: true },
      { name: 'content', meaning: "the skill's file as it is now", required: true },
    ],
  }),
  note({
    id: 'note.voice-conversation',
    title: 'Note: what was said by voice',
    noteLabel: { text: 'Voice conversation' },
    default: `The user talked to this chat by voice since your last turn. A fast voice model answered them without you. The conversation, in order:
{conversation}`,
    slots: [
      { name: 'conversation', meaning: 'the voice exchanges, one line each', required: true },
    ],
  }),
  note({
    id: 'note.branch-send-back',
    title: "Note: a side branch's conclusion",
    noteLabel: { text: 'From ', prefix: true },
    default: `From {branch} ({when}): {summary}`,
    slots: [
      { name: 'branch', meaning: 'the side branch name', required: true },
      { name: 'when', meaning: 'how long ago, spoken', required: true },
      { name: 'summary', meaning: 'its conclusion', required: true },
    ],
  }),
  note({
    id: 'note.document-edited',
    title: 'Note: the user edited a document',
    noteLabel: { text: 'Document edited' },
    default: `The user edited {path} since you last saw it. Diff:
\`\`\`diff
{diff}\`\`\``,
    slots: [
      { name: 'path', meaning: 'the document path', required: true },
      { name: 'diff', meaning: 'the unified diff', required: true },
    ],
  }),
  note({
    id: 'note.new-comment',
    title: 'Note: the user commented on a document',
    noteLabel: { text: 'New comment' },
    default: `The user left a comment on {path} (thread {thread}), anchored to: "{anchor}"
Comment: {comment}
Reply with patch_doc_reply({ path: {path-json}, threadId: {thread-json}, text: ... }).`,
    slots: [
      { name: 'path', meaning: 'the document path', required: true },
      { name: 'thread', meaning: 'the comment thread id', required: true },
      { name: 'anchor', meaning: 'the text the comment is anchored to', required: true },
      { name: 'comment', meaning: "the user's comment", required: true },
      { name: 'path-json', meaning: 'the path as a JSON string', required: true },
      { name: 'thread-json', meaning: 'the thread id as a JSON string', required: true },
    ],
  }),
  note({
    id: 'note.meeting-context',
    title: 'Note: the meeting as it stands',
    noteLabel: { text: 'Meeting context' },
    default: `A meeting is {status} in this chat (running {elapsed}). Answer questions about it from what follows; look things up and use your tools when asked. Do not take actions on other people's behalf unless the user asks. When the user asks you to add to or change the notes (a point, research on a point, the summary), do it with the patch_meeting_notes tool and say what you changed; never state a figure without a source.`,
    slots: [
      { name: 'status', meaning: 'live, paused or ended', required: true },
      { name: 'elapsed', meaning: 'how long the meeting has run', required: true },
    ],
  }),
];
