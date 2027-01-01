// REST doors for the host controls a surface sends as frames, so the CLI can
// reach any host's controls through the server (`patch hosts … --host`). A
// person asks, on a surface or at any host's command line; an agent is refused
// (`caller/routes.ts`) as its own host refuses it.
//
// One table: each row names the REST path and the wire frame it relays to the
// host the body names. The body IS the frame minus its `type`, validated by the
// frame's own wire schema, so a door can never accept what the host would not.
// Same answer as `POST /api/hosts/update`: 202 once the host has been sent it.
//
//   400 invalid_input | 404 unknown_host | 503 host_offline
//
// NO FALLBACK: an unregistered or offline host is refused up front.

import type { RefuseAway } from './host-away-refusal.js';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { ZodType } from 'zod';
import {
  HostComponentInstallEvent,
  HostComponentRemoveEvent,
  HostFolderAddEvent,
  HostTrustedFolderAddEvent,
  HostTrustedFolderRemoveEvent,
  HostFolderRemoveEvent,
  type WireEvent,
} from '@patch/wire';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from './host-addressing.js';
import { called } from './http/authed.js';
import { senderOf } from './caller/caller.js';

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
  {
    path: '/api/folders/trust',
    type: 'host.trusted_folder_add',
    schema: HostTrustedFolderAddEvent,
  },
  {
    path: '/api/folders/untrust',
    type: 'host.trusted_folder_remove',
    schema: HostTrustedFolderRemoveEvent,
  },
];

export interface HostControlRoutesDeps {
  refuseAway: RefuseAway;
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
      called(async (req, reply, caller) => {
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
          return reply.code(503).send(deps.refuseAway(frame.hostId));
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
        deps.hostLink.sendTo(frame.hostId, senderOf(caller), frame);
        deps.logger.info(
          { hostId: frame.hostId, type: control.type, requestedBy: senderOf(caller) },
          'host control relayed',
        );
        return reply.code(202).send({ ok: true, hostId: frame.hostId });
      }),
    );
  }
}
