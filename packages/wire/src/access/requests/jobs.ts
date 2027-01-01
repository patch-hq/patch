import { z } from 'zod';
import { optStr, path, quote, request, str, strict, text, WHO } from '../define.js';

const patch = { group: 'patch', ...WHO.patch } as const;

export const JOB_REQUESTS = {
  'jobs.see': request({
    ...patch,
    title: 'See your jobs',
    /** A job left out is every job: one request for the whole list. */
    subject: strict({ job: optStr, what: str }),
    lasts: (s) => s.job === undefined,
    details: (s) => [...text('Job', s.job), ...text('Sees', s.what)],
  }),
  'job.create': request({
    ...patch,
    title: 'Create a job',
    subject: strict({
      name: optStr,
      trigger: optStr,
      folder: optStr,
      hidden: z.literal(true).optional(),
      /** It outlives the chat that made it. */
      lasting: z.literal(true).optional(),
      /** A script or a gate, which runs a command with no turn to hold back. */
      command: strict({ kind: z.enum(['script', 'gate']), command: str }).optional(),
      /** The key of another job whose chats it joins. */
      key: optStr,
      does: optStr,
    }),
    details: (s) => [
      ...text('Job', s.name),
      ...text('Runs', s.trigger),
      ...path('Folder', s.folder),
      ...text('Chats', s.hidden ? 'Hidden' : undefined),
      ...text('Lasts', s.lasting ? 'After this chat ends' : undefined),
      ...text('Shared key', s.key),
      ...text('Kind', s.command && (s.command.kind === 'script' ? 'A script' : 'A gate')),
      ...quote('Command', s.command?.command),
      ...quote('Prompt', s.does),
    ],
  }),
  'job.change': request({
    ...patch,
    title: 'Change a job',
    subject: strict({ job: str, change: str, value: optStr }),
    details: (s) => [...text('Job', s.job), ...text('Change', s.change), ...quote('To', s.value)],
  }),
  'job.run': request({
    ...patch,
    title: 'Run a job now',
    /** `change`: what differs from the saved job. */
    subject: strict({ job: str, change: optStr }),
    details: (s) => [...text('Job', s.job), ...quote('Changes', s.change)],
  }),
  'job.delete': request({
    ...patch,
    title: 'Delete a job',
    subject: strict({ job: str }),
    details: (s) => text('Job', s.job),
  }),
  'webhook.see': request({
    ...patch,
    title: 'See what a webhook received',
    subject: strict({ webhook: optStr, what: str }),
    details: (s) => [...text('Webhook', s.webhook), ...text('Sees', s.what)],
  }),
  'webhook.change': request({
    ...patch,
    title: 'Change a webhook',
    subject: strict({ webhook: optStr, change: str, value: optStr }),
    details: (s) => [
      ...text('Webhook', s.webhook),
      ...text('Change', s.change),
      ...quote('To', s.value),
    ],
  }),
  'webhook.wake': request({
    ...patch,
    title: 'Wake this chat from a webhook',
    subject: strict({ target: str, filter: optStr, description: optStr }),
    details: (s) => [
      ...text('Webhook', s.target),
      ...quote('When', s.description),
      ...quote('Filter', s.filter),
    ],
  }),
  'webhook.secret': request({
    group: 'accounts',
    ...WHO.accounts,
    title: 'See a webhook’s secret',
    subject: strict({ webhook: str }),
    details: (s) => [...text('Webhook', s.webhook), ...text('Goes to', 'This agent')],
  }),
};
