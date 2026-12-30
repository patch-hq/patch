// The server asking a surface something and waiting for the answer (`createAsks` in @patch/wire, bound to the
// surfaces' connections). Only the developer-log pull asks one: its answer is not a frame on the socket but an
// HTTP upload the route feeds in as `device.log_upload`, with the surface the upload was authenticated as.

import type { Logger } from 'pino';
import { createAsks, plainDeadline, type DeviceLogRequestEvent } from '@patch/wire';
import type { SurfaceConnections } from './areas/connections.js';

export type LogUpload = { content: string } | { error: string };

/** The answer to a `device.log_request`; never on a socket. */
export interface DeviceLogUploadFrame {
  type: 'device.log_upload';
  requestId: string;
  upload: LogUpload;
}

type SurfaceFrame = DeviceLogRequestEvent | DeviceLogUploadFrame;

const SURFACE_ANSWER_TO = { 'device.log_request': 'device.log_upload' } as const;

export function createSurfaceAsks(deps: {
  connections: Pick<SurfaceConnections, 'sendToSurface' | 'onSurfaceGone'>;
  idGenerator: () => string;
  logger: Pick<Logger, 'warn'>;
}) {
  let onFrame: (frame: SurfaceFrame, from: string | null) => boolean = () => false;
  const asks = createAsks<SurfaceFrame, typeof SURFACE_ANSWER_TO>(
    {
      resolve: () => null,
      send: (_originId, frame, surfaceId) => {
        if (frame.type !== 'device.log_request')
          throw new Error(`${frame.type} is an answer, not a request`);
        return deps.connections.sendToSurface(surfaceId, frame);
      },
      onFrame: (handler) => void (onFrame = handler),
      onGone: (handler) => void deps.connections.onSurfaceGone((surfaceId) => handler(surfaceId)),
    },
    SURFACE_ANSWER_TO,
    { ...deps, deadline: plainDeadline },
  );
  return {
    asks,
    /** `surfaceId` uploaded `frame`'s answer; true when it answered an ask of that surface. */
    answer: (frame: DeviceLogUploadFrame, surfaceId: string): boolean => onFrame(frame, surfaceId),
  };
}
