import { z } from 'zod';
import { action, optStr, path, quote, str, strict, text } from './define.js';

const job = { name: optStr, trigger: optStr, folder: optStr };
const jobDetails = (s: {
  name?: string | undefined;
  trigger?: string | undefined;
  folder?: string | undefined;
}) => [...text('Job', s.name), ...text('Runs', s.trigger), ...path('Folder', s.folder)];

export const JOB_ACTIONS = {
  'job.list': action({
    area: 'jobs',
    lasts: true,
    title: 'See all your jobs',
    subject: strict({}),
    details: () => text('Reads', "Every job's name, what it does and when"),
  }),
  'job.read': action({
    area: 'jobs',
    title: "Read a job that isn't this chat's",
    subject: strict({ job: str, what: str }),
    details: (s) => [...text('Job', s.job), ...text('Reads', s.what)],
  }),
  'job.change': action({
    area: 'jobs',
    title: "Change a job that isn't this chat's",
    subject: strict({ job: str, change: str, value: optStr }),
    details: (s) => [...text('Job', s.job), ...text('Change', s.change), ...quote('To', s.value)],
  }),
  'job.create-lasting': action({
    area: 'jobs',
    title: 'Create a job that outlives this chat',
    subject: strict({ ...job, does: optStr }),
    details: (s) => [...jobDetails(s), ...quote('Does', s.does)],
  }),
  'job.create-hidden': action({
    area: 'jobs',
    title: 'Create a job whose chats are hidden',
    subject: strict({ ...job, does: optStr }),
    details: (s) => [...jobDetails(s), ...quote('Does', s.does)],
  }),
  'job.restricted-command': action({
    area: 'jobs',
    title: 'Create a job that runs a command, from work that outside content started',
    subject: strict({ ...job, kind: z.enum(['script', 'gate']), command: str }),
    details: (s) => [
      ...jobDetails(s),
      ...text('Kind', s.kind === 'script' ? 'A script' : 'A gate'),
      ...quote('Command', s.command),
    ],
  }),
  'job.join-chats': action({
    area: 'jobs',
    title: "Create a job that joins another job's chats",
    subject: strict({ ...job, key: str, does: optStr }),
    details: (s) => [...jobDetails(s), ...text('Shared key', s.key), ...quote('Does', s.does)],
  }),
  'job.run-draft': action({
    area: 'jobs',
    title: "Run a job with changes that aren't saved",
    subject: strict({ job: str, change: optStr }),
    details: (s) => [...text('Job', s.job), ...quote('Changes', s.change)],
  }),
  'job.outside-access': action({
    area: 'jobs',
    everyTime: (s) => s.full,
    title: 'Change what outside content may do in a job',
    subject: strict({ job: str, full: z.boolean() }),
    details: (s) => [
      ...text('Job', s.job),
      ...text(
        'Outside content may',
        s.full ? 'Do everything the job can' : 'Only what a restricted chat can',
      ),
    ],
  }),
} as const;
