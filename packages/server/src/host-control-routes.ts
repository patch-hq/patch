// REST doors for the host controls a surface sends as frames, so the CLI can
// reach another host's controls through the server (`patch hosts … --host`).
//
// One table: each row names the REST path and the wire frame it relays to the
// host the body names. The body IS the frame minus its `type`, validated by the
// frame's own wire schema, so a door can never accept what the host would not.
// Same answer as `POST /api/hosts/update`: 202 once the host has been sent it.
//
//   400 invalid_input | 404 unknown_host | 503 host_offline
//
// NO FALLBACK: an unregistered or offline host is refused up front.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ZodType } from 'zod';
import {
  HostComponentInstallEvent,
  HostComponentRemoveEvent,
  HostFolderAddEvent,
  HostFolderRemoveEvent,
  type WireEvent,
} from '@patch/wire';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { authed } from './http/authed.js';

interface HostControl {
  path: string;
  type: WireEvent['type'];
  schema: ZodType;
}

const HOST_CONTROLS: HostControl[] = [
  {
    path: '/api/hosts/components/install',
    type: 'host.component_install',
    schema: HostComponentInstallEvent,
  },
  {
    path: '/api/hosts/components/remove',
    type: 'host.component_remove',
    schema: HostComponentRemoveEvent,
  },
  { path: '/api/folders/add', type: 'host.folder_add', schema: HostFolderAddEvent },
  { path: '/api/folders/remove', type: 'host.folder_remove', schema: HostFolderRemoveEvent },
];

export interface HostControlRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  /** Component ids the host last reported it offers; undefined if it has not reported. */
  offeredComponents: (hostId: string) => string[] | undefined;
}

export function registerHostControlRoutes(app: FastifyInstance, deps: HostControlRoutesDeps): void {
  for (const control of HOST_CONTROLS) {
    app.post(
      control.path,
      authed(deps.registry, async (req, reply, auth) => {
        const parsed = control.schema.safeParse({
          ...(req.body as object | null | undefined),
          type: control.type,
        });
        if (!parsed.success) {
          return reply.code(400).send({ error: 'invalid_input', message: parsed.error.message });
        }
        const frame = parsed.data as WireEvent & { hostId: string };
        const unknownHost = checkRegisteredHost(deps.registry, frame.hostId);
        if (unknownHost) return reply.code(UNKNOWN_HOST_STATUS).send(unknownHost);
        if (!deps.hostLink.isOnline(frame.hostId)) {
          return reply.code(503).send({
            error: 'host_offline',
            message: `${frame.hostId} is offline`,
            hostId: frame.hostId,
          });
        }
        // The host's own refusal of an unknown component goes out-of-band to
        // surfaces, never back to this caller, so a bad id would be a silent 202.
        // Refuse it here against what the host reported it offers.
        if (frame.type === 'host.component_install' || frame.type === 'host.component_remove') {
          const componentId = (frame as { componentId: string }).componentId;
          const offered = deps.offeredComponents(frame.hostId);
          if (offered && !offered.includes(componentId)) {
            return reply.code(400).send({
              error: 'component_not_offered',
              message: `${frame.hostId} does not offer component "${componentId}" (offers: ${offered.join(', ') || 'none'})`,
              hostId: frame.hostId,
            });
          }
        }
        deps.hostLink.sendTo(frame.hostId, auth.surfaceId, frame);
        deps.logger.info(
          { hostId: frame.hostId, type: control.type, requestedBy: auth.surfaceId },
          'host control relayed',
        );
        return reply.code(202).send({ ok: true, hostId: frame.hostId });
      }),
    );
  }
}
