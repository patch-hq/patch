import { z } from 'zod';
import {
  ClaudeMcpEntry,
  ClaudeMcpOrigin,
  ClaudeMcpTarget,
  HostAccountEvent,
  HostBackend,
  HostInfoEvent,
} from '../events.js';
import type { HealthzResponse } from '../index.js';
import { route } from './route.js';

const PathBody = z.object({ path: z.string().min(1) }).strict();
const ComponentBody = z.object({ componentId: z.string().min(1) }).strict();
const FolderSnapshot = z.object({ roots: z.array(z.string()), recent: z.array(z.string()) });

/** Answered without the local key: it is what a service manager probes. */
export const hostHealthz = route({
  method: 'GET',
  path: '/healthz',
  result: z.custom<HealthzResponse>(),
});

export const folderAccess = route({
  method: 'GET',
  path: '/folder-access',
  result: z.object({
    applicable: z.boolean(),
    folders: z.array(
      z.object({
        folder: z.string(),
        status: z.enum(['ok', 'denied', 'timeout']),
        detail: z.string().optional(),
      }),
    ),
    advice: z.string().optional(),
  }),
});

export const hostDescribe = route({ method: 'GET', path: '/host', result: HostInfoEvent });

export const foldersList = route({ method: 'GET', path: '/folders', result: FolderSnapshot });

export const foldersAdd = route({
  method: 'POST',
  path: '/folders/add',
  body: PathBody,
  result: FolderSnapshot.extend({ ok: z.boolean() }),
});

export const foldersRemove = route({
  method: 'POST',
  path: '/folders/remove',
  body: PathBody,
  result: FolderSnapshot.extend({ ok: z.boolean() }),
});

const ClaudeMcpBody = z.object({ name: ClaudeMcpEntry.shape.name, origin: ClaudeMcpOrigin });

export const claudeMcpSave = route({
  method: 'POST',
  path: '/claude-mcp/save',
  body: ClaudeMcpBody.extend({ server: ClaudeMcpTarget }).strict(),
  result: z.object({ ok: z.boolean() }),
});

export const claudeMcpRemove = route({
  method: 'POST',
  path: '/claude-mcp/remove',
  body: ClaudeMcpBody.strict(),
  result: z.object({ ok: z.boolean() }),
});

export const backends = route({
  method: 'GET',
  path: '/backends',
  result: z.object({
    backends: z.array(HostBackend),
    accounts: HostAccountEvent.shape.accounts,
  }),
});

export const models = route({
  method: 'GET',
  path: '/models',
  result: z.object({
    models: z.array(z.object({ id: z.string(), label: z.string(), backend: z.string() })),
    errors: z.array(z.object({ backend: z.string(), message: z.string() })).optional(),
  }),
});

const ComponentsResult = z.object({ ok: z.boolean(), components: HostInfoEvent.shape.components });

export const componentInstall = route({
  method: 'POST',
  path: '/components/install',
  body: ComponentBody,
  result: ComponentsResult,
});

export const componentRemove = route({
  method: 'POST',
  path: '/components/remove',
  body: ComponentBody,
  result: ComponentsResult,
});

/** A host that knows of no newer build says so (409 `no_update_available`); `deferred` is answered 202. */
export const hostUpdate = route({
  method: 'POST',
  path: '/update',
  result: z.object({ ok: z.boolean(), message: z.string(), deferred: z.boolean().optional() }),
});
