import { z } from 'zod';
import { route } from './route.js';

// Key order is the order a bad request's validation message lists its missing fields in.
const PadBody = z
  .object({
    op: z.enum(['create', 'update', 'reply', 'list', 'collect', 'capture']),
    surface: z.enum(['web', 'phone']).optional(),
    callerChatId: z.string().min(1),
    /** Chat-folder-relative folder holding the Pad's screens (create/update). */
    dir: z.string().min(1).optional(),
    padId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    app: z.string().min(1).optional(),
    device: z.enum(['desktop', 'phone']).optional(),
    text: z.string().min(1).optional(),
  })
  .strict();

const ArtifactBody = z
  .object({
    path: z.string().min(1),
    title: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

const ArtifactListBody = z
  .object({ archived: z.boolean().optional(), callerChatId: z.string().min(1) })
  .strict();
const ArtifactArchiveBody = z
  .object({
    artifactIds: z.array(z.string().min(1)).min(1).max(1000),
    restore: z.boolean().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

/** `view_file` takes a path inside the chat folder (or the chat's own config dir); `link_file` any path on this host's disk, since nothing is read or published. */
const FileBody = z
  .object({ file_path: z.string().min(1), callerChatId: z.string().min(1) })
  .strict();

export const artifact = route({
  method: 'POST',
  path: '/internal/artifact',
  body: ArtifactBody,
  result: z.object({
    ok: z.boolean(),
    artifactId: z.string(),
    url: z.string(),
    title: z.string(),
    path: z.string(),
  }),
});

export const artifactList = route({
  method: 'POST',
  path: '/internal/artifact-list',
  body: ArtifactListBody,
  result: z.unknown(),
});

export const artifactArchive = route({
  method: 'POST',
  path: '/internal/artifact-archive',
  body: ArtifactArchiveBody,
  result: z.unknown(),
});

export const pad = route({
  method: 'POST',
  path: '/internal/pad',
  body: PadBody,
  result: z.unknown(),
});

export const viewFile = route({
  method: 'POST',
  path: '/internal/view_file',
  body: FileBody,
  result: z
    .object({
      ok: z.boolean(),
      url: z.string(),
      name: z.string(),
      shown: z.boolean(),
      kind: z.string(),
      path: z.string(),
      absPath: z.string(),
    })
    .passthrough(),
});

export const linkFile = route({
  method: 'POST',
  path: '/internal/link_file',
  body: FileBody,
  result: z
    .object({
      ok: z.boolean(),
      linked: z.boolean(),
      kind: z.string(),
      name: z.string(),
      absPath: z.string(),
      isDirectory: z.boolean(),
    })
    .passthrough(),
});
