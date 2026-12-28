// Jobs as people really keep them, odd ones included. Every test that opens a
// job opens all of these.

import type { Job } from '@patch/wire/jobs';
import { makeJob } from '../../src/testing/jobFixtures.js';

const spawn = {
  type: 'spawn',
  hostId: 'h1',
  folder: '/work',
  prompt: 'Look at {{gate.stdout}}',
} as const;

export const NOW = Date.UTC(2026, 11, 28, 13, 5); // 28 Dec 2026, 13:05 UTC
export const ZONE = 'Europe/London';

export const CORPUS: Record<string, Job> = {
  plainCron: makeJob({ id: 'plain' }),
  dailyInZone: makeJob({
    id: 'daily',
    trigger: { type: 'cron', expression: '0 9 * * 1-5', timezone: 'Europe/London' },
  }),
  oneOffAsCron: makeJob({
    id: 'oneoff-cron',
    oneOff: true,
    trigger: { type: 'cron', expression: '0 8 24 9 *', timezone: 'Europe/London' },
    action: { type: 'spawn', hostId: 'h1', folder: '/work', prompt: 'Happy anniversary' },
  }),
  oneOffLeapDay: makeJob({
    id: 'oneoff-leap',
    oneOff: true,
    trigger: { type: 'cron', expression: '30 2 29 2 *', timezone: 'UTC' },
  }),
  oneOffOddCron: makeJob({
    id: 'oneoff-odd',
    oneOff: true,
    trigger: { type: 'cron', expression: '0 8 * * 1,3', timezone: 'Europe/London' },
  }),
  oneOffImpossibleDay: makeJob({
    id: 'oneoff-31apr',
    oneOff: true,
    trigger: { type: 'cron', expression: '0 8 31 4 *' },
  }),
  oneOffRecurrence: makeJob({
    id: 'oneoff-rrule',
    oneOff: true,
    trigger: {
      type: 'recurrence',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0',
      timezone: 'Europe/London',
    },
  }),
  oneOffFollows: makeJob({
    id: 'oneoff-follows',
    oneOff: true,
    trigger: { type: 'follows', jobId: 'plain' },
  }),
  oneOffCheck: makeJob({
    id: 'oneoff-check',
    oneOff: true,
    trigger: { type: 'cron', expression: '*/5 * * * *', timezone: 'Europe/London' },
    gate: { hostId: 'h1', folder: '/work', command: '[ -f done ] || { echo waiting; exit 1; }' },
  }),
  oneOffCheckOdd: makeJob({
    id: 'oneoff-check-odd',
    oneOff: true,
    trigger: { type: 'cron', expression: '*/45 9-17 * * 1-5' },
    gate: { hostId: 'h1', folder: '/work', command: 'true', timeoutMs: 5000 },
  }),
  oneOffWebhook: makeJob({
    id: 'oneoff-webhook',
    oneOff: true,
    trigger: { type: 'webhook', address: 'a1' },
  }),
  oneOffWebhookWithGate: makeJob({
    id: 'oneoff-webhook-gate',
    oneOff: true,
    trigger: { type: 'webhook', address: 'a1' },
    gate: { hostId: 'h1', folder: '/work', command: 'test -s new.txt' },
  }),
  gateElsewhere: makeJob({
    id: 'gate-elsewhere',
    trigger: { type: 'cron', expression: '*/5 * * * *', timezone: 'Europe/London' },
    action: spawn,
    gate: { hostId: 'h2', folder: '/srv/photos', command: 'find . -mmin -5', timeoutMs: 20000 },
  }),
  gateOnMessage: makeJob({
    id: 'gate-message',
    action: { type: 'message', chatId: 'c1', prompt: 'ping' },
    gate: { hostId: 'h2', folder: '/srv', command: 'echo hi' },
  }),
  payloadSections: makeJob({
    id: 'sections',
    trigger: { type: 'webhook', address: 'a1' },
    action: {
      type: 'continue',
      hostId: 'h1',
      folder: '/work',
      prompt:
        'Tasks:\n{{#payload}}\n- {{content}}\n{{^content}}untitled{{/content}}\n{{/payload}}\n{{#payload.event_data}}{{id}}{{/payload.event_data}}',
      key: '{{payload.event_data.id}}',
      includePayload: false,
      goals: [],
    } as unknown as Job['action'],
    queueing: { mode: 'queue', concurrency: 2, key: '{{payload.event_data.id}}' },
  }),
  bareConcurrency: makeJob({ id: 'bare', concurrency: 3, timeoutMinutes: 45 }),
  appendChat: makeJob({
    id: 'append',
    action: { type: 'continue', hostId: 'h1', folder: '/work', prompt: 'tick' },
    queueing: {
      mode: 'append',
      idleTimeoutMs: 3_600_000,
      resetAfterMessages: 20,
      followActivity: true,
    },
  }),
  parallel: makeJob({ id: 'parallel', queueing: { mode: 'parallel' } }),
  windowParis: makeJob({
    id: 'window',
    trigger: { type: 'cron', expression: '*/15 * * * *', timezone: 'Europe/London' },
    window: { start: '22:00', end: '06:00', timezone: 'Europe/Paris', days: [1, 2, 3, 4, 5] },
  }),
  windowAllDaySomeDays: makeJob({
    id: 'window-allday',
    window: { start: '00:00', end: '23:59', timezone: 'Europe/London', days: [6, 7] },
  }),
  dated: makeJob({
    id: 'dated',
    filter:
      'now >= "2027-01-04T00:00:00.000Z" and now <= "2027-03-31T23:59:59.999Z" and payload.firedAt != ""',
  }),
  oddFilter: makeJob({ id: 'odd-filter', filter: 'payload.a = "x" or payload.b = "y"' }),
  nowEquals: makeJob({ id: 'now-eq', filter: 'now = "2027-01-01T00:00:00.000Z"' }),
  follows: makeJob({ id: 'follows', trigger: { type: 'follows', jobId: 'plain', on: 'any' } }),
  script: makeJob({
    id: 'script',
    action: { type: 'script', hostId: 'h1', folder: '/work', command: 'echo hi', timeoutMs: 90000 },
  }),
  grouped: makeJob({ id: 'grouped', group: 'Photos', enabled: false }),
};
