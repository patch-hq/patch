import { z } from 'zod';
import { ManagerWake } from '../events.js';
import { route } from './route.js';

/** One registered computer, as the Manager sees it: reachable now, and what it runs. */
const HostRow = z.object({
  hostId: z.string(),
  hostName: z.string().nullable(),
  online: z.boolean(),
  /** Absent for a computer that has not reported since the server started. */
  version: z.string().optional(),
  updateAvailable: z.boolean().optional(),
  /** The server's verdict on the version (`ok`, or why it is too old or too new). */
  compat: z.string().optional(),
});

export const hostsList = route({
  method: 'GET',
  path: '/internal/hosts',
  result: z.object({ hosts: z.array(HostRow) }),
});

const ManagerState = z.object({
  /** The Manager chat is switched on (not disabled). */
  autoManager: z.boolean(),
  finished: z.object({
    mode: ManagerWake,
    intervalMinutes: z.number().int().positive(),
    waiting: z.number().int(),
    sending: z.number().int(),
    lastSent: z.object({ at: z.number(), chats: z.number() }).nullable(),
    held: z.string().optional(),
  }),
});

export const managerStatus = route({
  method: 'GET',
  path: '/internal/manager',
  result: ManagerState,
});

export const managerSet = route({
  method: 'POST',
  path: '/internal/manager',
  body: z.object({ autoManager: z.boolean() }).strict(),
  result: ManagerState,
});
