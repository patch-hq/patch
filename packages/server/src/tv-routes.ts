// TV settings REST (spec/16 § TV): what Settings → Devices → TV reads and
// changes. The PIN is write-only, and a new one needs no old one: only a person's
// app may set it, and that is where a forgotten one is replaced.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isPerson } from './caller/caller.js';
import type { Registry } from './registry.js';
import type { TvService } from './tv.js';
import type { ScreenInfo } from './screens.js';
import { authed } from './http/authed.js';

const BedtimeBody = z
  .object({
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    /** Null: the default end. */
    end: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .nullable(),
  })
  .strict();
const PinBody = z.object({ pin: z.string() }).strict();

export function registerTvRoutes(
  app: FastifyInstance,
  deps: {
    registry: Registry;
    tv: TvService;
    tvs: () => ScreenInfo[];
    isOnline: (tvId: string) => boolean;
  },
): void {
  app.get(
    '/api/tv',
    authed(deps.registry, async () => {
      const b = deps.tv.bedtime();
      // Needs the account time zone; say so rather than fail the whole panel.
      let lockedReason: string | null = null;
      let problem: string | null = null;
      try {
        lockedReason = deps.tv.lockedReason();
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
      }
      return {
        bedtimeStart: b.start,
        bedtimeEnd: b.end,
        bedtimeEndIsDefault: b.endIsDefault,
        pinSet: deps.tv.pinIsSet(),
        lockedReason,
        problem,
        tvs: deps.tvs().map((t) => ({ id: t.id, label: t.label, online: deps.isOnline(t.id) })),
      };
    }),
  );

  app.put(
    '/api/tv/bedtime',
    authed(deps.registry, async (req, reply, caller) => {
      const body = BedtimeBody.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: 'start is a time like 22:00; end is a time or null',
        });
      }
      try {
        deps.tv.setBedtime(body.data.start, body.data.end, { person: isPerson(caller) });
      } catch (err) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return { ok: true };
    }),
  );

  app.put(
    '/api/tv/pin',
    authed(deps.registry, async (req, reply) => {
      const body = PinBody.safeParse(req.body);
      if (!body.success)
        return reply.code(400).send({ error: 'invalid_input', message: 'pin is required' });
      try {
        deps.tv.setPin(body.data.pin);
      } catch (err) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return { ok: true };
    }),
  );
}
