// Moving the server to another machine (spec/11 § Moving the server). What a
// surface is shown of a move, the frames the server sends a host for it, and
// the bodies of the routes the target host and the surface call.

import { z } from 'zod';

/** The steps the Move screen lists, in order. Commit happens between `copy` and `start`. */
export const SERVER_MOVE_STEPS = ['install', 'stop', 'copy', 'start', 'reconnect'] as const;
export const ServerMoveStep = z.enum(SERVER_MOVE_STEPS);
export type ServerMoveStep = z.infer<typeof ServerMoveStep>;

export const ServerMoveStepStatus = z.enum(['pending', 'active', 'done', 'failed']);
export type ServerMoveStepStatus = z.infer<typeof ServerMoveStepStatus>;

/** `running` until every step is done, then `done`; `failed` and `cancelled` leave the old server running. */
export const ServerMoveState = z.enum(['running', 'done', 'failed', 'cancelled']);
export type ServerMoveState = z.infer<typeof ServerMoveState>;

/** The Move screen's whole picture of one move; the server that holds the move sends it whole each time it changes. */
export const ServerMoveRecord = z
  .object({
    moveId: z.string().min(1),
    state: ServerMoveState,
    targetHostId: z.string().min(1),
    targetName: z.string().min(1),
    steps: z.array(z.object({ step: ServerMoveStep, status: ServerMoveStepStatus }).strict()),
    /** True until the target has verified the copy and the old server has handed over; Cancel is offered only while it is. */
    cancellable: z.boolean(),
    /** The data folder's size, from the freeze; absent before it. */
    copy: z
      .object({
        files: z.number().int().nonnegative(),
        filesDone: z.number().int().nonnegative(),
        bytes: z.number().int().nonnegative(),
        bytesDone: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** Hosts that were connected when the old server stopped, and how many have connected to the new one. */
    hosts: z
      .object({
        expected: z.number().int().nonnegative(),
        reconnected: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** Why a move failed or was cancelled, in words for the screen. */
    reason: z.string().optional(),
    startedAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .strict();
export type ServerMoveRecord = z.infer<typeof ServerMoveRecord>;

/** Server -> surfaces: the move changed. `move: null` once it is confirmed and forgotten. */
export const ServerMoveProgressEvent = z
  .object({
    type: z.literal('server.move.progress'),
    move: ServerMoveRecord.nullable(),
  })
  .strict();
export type ServerMoveProgressEvent = z.infer<typeof ServerMoveProgressEvent>;

/** Server -> the target host: take this server over. Sent only to a host that reports `serverMove`. */
export const ServerMoveStartEvent = z
  .object({
    type: z.literal('server.move.start'),
    hostId: z.string().min(1),
    moveId: z.string().min(1),
  })
  .strict();
export type ServerMoveStartEvent = z.infer<typeof ServerMoveStartEvent>;

/** The relay a server is reached through: what a pairing code carries. */
export const ServerEndpointRelay = z
  .object({ url: z.string().min(1), channel: z.string().min(1), serverKey: z.string().min(1) })
  .strict();
export type ServerEndpointRelay = z.infer<typeof ServerEndpointRelay>;

/**
 * Server -> host: from now on dial the server through this relay. Sent to every
 * host that reports `serverMove`, before the server stops, so a host that
 * reached it on its own machine's loopback finds it again wherever it goes.
 */
export const ServerEndpointEvent = z
  .object({
    type: z.literal('server.endpoint'),
    hostId: z.string().min(1),
    relay: ServerEndpointRelay,
  })
  .strict();
export type ServerEndpointEvent = z.infer<typeof ServerEndpointEvent>;

/** `GET /api/server-move/preflight`: where the server can move and what it costs. */
export const ServerMovePreflight = z
  .object({
    /** Whether this server can be moved at all; `reason` says why not. */
    eligible: z.boolean(),
    reason: z.string().optional(),
    /** The data folder, as the copy will carry it. */
    dataBytes: z.number().int().nonnegative(),
    dataFiles: z.number().int().nonnegative(),
    /** At or above this the start route needs `confirmLargeCopy`. */
    largeCopyBytes: z.number().int().positive(),
    /** Every host the account has; the ones that cannot take the server say why. */
    targets: z.array(
      z
        .object({
          hostId: z.string().min(1),
          name: z.string(),
          online: z.boolean(),
          eligible: z.boolean(),
          reason: z.string().optional(),
          /** This host runs on the machine the server runs on (same machine id on both). */
          current: z.literal(true).optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type ServerMovePreflight = z.infer<typeof ServerMovePreflight>;

/** `POST /api/server-move` body. */
export const ServerMoveStartRequest = z
  .object({ targetHostId: z.string().min(1), confirmLargeCopy: z.boolean().optional() })
  .strict();
export type ServerMoveStartRequest = z.infer<typeof ServerMoveStartRequest>;

/** The `error` of a refused move route. */
export const SERVER_MOVE_ERRORS = [
  'not_relayed',
  'relay_down',
  'not_managed',
  'no_release',
  'unknown_host',
  'host_offline',
  'already_moving',
  'large_copy_unconfirmed',
  'not_cancellable',
  'no_move',
  'unknown_move',
  'not_frozen',
  'frozen',
  'keys_not_taken',
] as const;
export type ServerMoveError = (typeof SERVER_MOVE_ERRORS)[number];

/** Bytes the target asks for in one chunk request: under the relay's per-message cap, so a relayed answer is one message. */
export const SERVER_MOVE_CHUNK_BYTES = 48 * 1024;
/** Manifest entries per page, so a page fits one relayed answer too. */
export const SERVER_MOVE_MANIFEST_PAGE = 200;
/** The size from which the surface must show the size and the start route needs it confirmed. */
export const SERVER_MOVE_LARGE_COPY_BYTES = 2 * 1024 ** 3;

/** One file of the frozen data folder as the manifest lists it. */
export const ServerMoveManifestEntry = z
  .object({
    /** Names under the folder, which the target joins to its own. */
    path: z
      .string()
      .refine((p) => p.split(/[\\/]/).every((name) => !['', '.', '..'].includes(name)), {
        message: 'not a path inside the data folder',
      }),
    size: z.number().int().nonnegative(),
    sha256: z.string().length(64),
    mode: z.number().int().min(0).max(0o777),
    /** An empty folder, carried so the target has it; it has no content. */
    dir: z.literal(true).optional(),
  })
  .strict();
export type ServerMoveManifestEntry = z.infer<typeof ServerMoveManifestEntry>;

/** One page of `GET /api/server-move/manifest`. */
export const ServerMoveManifestPage = z
  .object({ entries: z.array(ServerMoveManifestEntry), next: z.number().int().nullable() })
  .strict();

/** What a freeze returns: the numbers the copy is checked against. */
export const ServerMoveFrozen = z
  .object({
    moveId: z.string().min(1),
    rootHash: z.string().length(64),
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    /** The settings the server runs with that live outside its data folder: lines of the new one's `server.env`. */
    config: z.object({ PATCH_RELAY_URL: z.string().url().regex(/^\S+$/).optional() }).strict(),
    /** Hosts connected when the server stopped; the reconnect step counts them back. */
    hosts: z.array(z.string()),
  })
  .strict();
export type ServerMoveFrozen = z.infer<typeof ServerMoveFrozen>;

/** `GET /api/server-move/keys`: each account folder's secrets key, base64, which no longer travels in the data folder. */
export const ServerMoveKeys = z.object({ keys: z.record(z.string()) }).strict();
export type ServerMoveKeys = z.infer<typeof ServerMoveKeys>;

/** `POST /api/server-move/progress` body, from the target host. */
export const ServerMoveProgressReport = z
  .object({
    moveId: z.string().min(1),
    copy: z
      .object({
        filesDone: z.number().int().nonnegative(),
        bytesDone: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export type ServerMoveProgressReport = z.infer<typeof ServerMoveProgressReport>;
