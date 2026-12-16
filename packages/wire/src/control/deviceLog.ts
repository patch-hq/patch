import { z } from 'zod';
import { route } from './route.js';

/** How far back to read: a count and a unit, `30m`, `2h`, `7d`. */
export const DEVICE_LOG_SINCE = /^[1-9]\d*[mhd]$/;

/** A paired device's developer log (spec/21), pulled to this host. Refused while developer logging is off. */
export const deviceLog = route({
  method: 'POST',
  path: '/device-log',
  body: z
    .object({
      device: z.string().min(1),
      since: z.string().regex(DEVICE_LOG_SINCE, 'a count and a unit: 30m, 2h, 7d').optional(),
    })
    .strict(),
  result: z.object({ device: z.string(), path: z.string(), lines: z.number().int() }),
});
