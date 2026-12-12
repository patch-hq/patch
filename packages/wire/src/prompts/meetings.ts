// Meetings and background jobs (BUILD-PLAN § 1, groups "Meetings" and "Background jobs"): the
// instruction blocks of each meeting pass, and what a job is told about acting alone. The text is
// the wire constants the meeting settings already showed; the lines around them (headings, the
// JSON the reply must have) stay in code so the reply stays parseable.

import { DEFAULT_JOB_AUTONOMY_PROMPT } from '../job-autonomy-prompt.js';
import {
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  MEETING_CLEANUP_INSTRUCTIONS,
  MEETING_NOTES_FRAME,
  MEETING_RESEARCH_INSTRUCTIONS,
  MEETING_RESEARCH_RULES,
  MEETING_WRITEUP_INSTRUCTIONS,
} from '../meeting-prompts.js';
import { sentToAll } from './sent.js';
import type { PromptEntry } from './types.js';

const meeting = (e: Pick<PromptEntry, 'id' | 'title' | 'readBy' | 'default'>): PromptEntry => ({
  group: 'Meetings',
  slots: [],
  sentTo: sentToAll(),
  owner: 'patch',
  ...e,
});

export const MEETING_ENTRIES: readonly PromptEntry[] = [
  meeting({
    id: 'meeting.frame',
    title: 'Live notes: who is who and how to write them',
    readBy: 'Read by the meeting model each time it updates the live notes',
    default: MEETING_NOTES_FRAME.join('\n'),
  }),
  meeting({
    id: 'meeting.now',
    title: 'Live notes: what is happening now',
    readBy: 'Read by the meeting model each time it updates the live notes',
    default: DEFAULT_MEETING_NOW_PROMPT,
  }),
  meeting({
    id: 'meeting.notes',
    title: 'Live notes: the topics',
    readBy: 'Read by the meeting model each time it updates the live notes',
    default: DEFAULT_MEETING_NOTES_PROMPT,
  }),
  meeting({
    id: 'meeting.actions',
    title: 'Live notes: the actions',
    readBy: 'Read by the meeting model each time it updates the live notes',
    default: DEFAULT_MEETING_ACTIONS_PROMPT,
  }),
  meeting({
    id: 'meeting.cleanup-instructions',
    title: 'Transcript clean-up',
    readBy: 'Read by the meeting model when it repairs mis-heard names in the transcript',
    default: MEETING_CLEANUP_INSTRUCTIONS.join('\n'),
  }),
  meeting({
    id: 'meeting.research-instructions',
    title: 'Research aide',
    readBy: 'Read by the meeting model when it looks things up during a meeting',
    default: MEETING_RESEARCH_INSTRUCTIONS.join('\n'),
  }),
  meeting({
    id: 'meeting.research-rules',
    title: 'Research aide: what earns a card',
    readBy: 'Read by the meeting model when it looks things up during a meeting',
    default: MEETING_RESEARCH_RULES.join('\n'),
  }),
  meeting({
    id: 'meeting.writeup-instructions',
    title: 'Final write-up',
    readBy: 'Read by the meeting model when it writes the meeting up at the end',
    default: MEETING_WRITEUP_INSTRUCTIONS.join('\n'),
  }),
];

export const JOB_ENTRIES: readonly PromptEntry[] = [
  {
    id: 'job.autonomy',
    group: 'Background jobs',
    title: 'Jobs: acting without the user',
    readBy: 'Added to the instructions of a scheduled job that runs without anyone watching',
    default: DEFAULT_JOB_AUTONOMY_PROMPT,
    slots: [],
    sentTo: sentToAll(),
    owner: 'patch',
  },
  {
    id: 'job.ran-late-name',
    group: 'Background jobs',
    title: 'Jobs: name of a chat that ran late',
    readBy: 'Names the chat a scheduled job starts when its host was offline past the due time',
    default: '{name} \u2014 ran late (due {due})',
    slots: [
      { name: 'name', meaning: "the job's name", required: true },
      { name: 'due', meaning: 'when it was due, in the account time zone', required: true },
    ],
    sentTo: sentToAll(),
    owner: 'patch',
  },
  {
    id: 'job.ran-late-note',
    group: 'Background jobs',
    title: 'Jobs: note on a message that ran late',
    readBy:
      'Opens a message a scheduled job sends into a chat when its host was offline past the due time',
    default: '[Ran late (due {due}): its host was offline.]',
    slots: [{ name: 'due', meaning: 'when it was due, in the account time zone', required: true }],
    sentTo: sentToAll(),
    owner: 'patch',
  },
];
