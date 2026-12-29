// Diagnostics on a voice device (spec/16 § Diagnostics). The account owner
// sends one console command over the device's control socket; the device runs
// it and answers with `diag_result`, a capture arriving as further chunks of
// the same answer. The waiting is the device asks' (`peer-asks.ts`); this puts
// the chunks back together. NO FALLBACKS: an offline device, a silent one or an answer the
// device marks as failed is reported as exactly that.

import type { DeviceDiagFrame } from '@patch/wire/device-control';
import type { DeviceAsks } from './device-control.js';

/** Longest a device may take to answer, beyond the time the command itself asks for. */
export const DIAG_ANSWER_MS = 20_000;
/** The longest any command may ask for (the firmware's own cap on `miclevel`). */
const DIAG_COMMAND_MAX_MS = 60_000;
/** The longest clip a command may carry (the firmware keeps 15 s). */
export const DIAG_CLIP_MAX_BYTES = 16_000 * 2 * 15;
/** The most one answer's frames may add up to: the longest clip in base64, its frames' JSON and the text. */
export const DIAG_ANSWER_MAX_CHARS = 1024 * 1024;
/**
 * PCM bytes per chunk of a clip: its base64 and the frame around it stay under
 * the device's 4 KB control-socket frame.
 */
export const DIAG_CLIP_CHUNK_BYTES = 1800;

export interface DiagAnswer {
  /** False when the device did not know the command or refused it. */
  ok: boolean;
  output: string;
  /** PCM16 16 kHz mono, when the command was a capture. */
  audio?: Buffer;
}

export class DiagError extends Error {
  constructor(
    readonly code: 'device_offline' | 'device_timeout' | 'device_answer_too_large',
    message: string,
  ) {
    super(message);
  }
}

/**
 * How long to wait for `command`: the measurement it asks for (its first
 * number, in ms, for `miclevel`, `capture` and the like) plus the answer time.
 */
export function diagTimeoutMs(command: string, clipBytes = 0): number {
  const n = /^\S+\s+(\d+)/.exec(command);
  const asked = n ? Math.min(Number(n[1]), DIAG_COMMAND_MAX_MS) : 0;
  return asked + Math.ceil(clipBytes / 32) + DIAG_ANSWER_MS;
}

const NOT_CONNECTED = 'the device is not connected';

export class DeviceDiag {
  constructor(
    private readonly deps: {
      asks: DeviceAsks['asks'];
      /** Whether `deviceId` is a connected voice device. */
      connected: (deviceId: string) => boolean;
      /** Send a frame to a connected voice device; false when it is not connected. */
      send: (deviceId: string, frame: DeviceDiagFrame) => boolean;
      timeoutMs?: (command: string, clipBytes: number) => number;
    },
  ) {}

  /** Run `command`, with `clip` (PCM16 16 kHz mono) sent ahead of it when given. */
  async run(deviceId: string, command: string, clip?: Buffer): Promise<DiagAnswer> {
    if (!this.deps.connected(deviceId)) throw new DiagError('device_offline', NOT_CONNECTED);
    const timeoutMs = (this.deps.timeoutMs ?? diagTimeoutMs)(command, clip?.length ?? 0);
    const stop = new AbortController();
    const got = { ok: true, output: '', audio: [] as Buffer[], chars: 0 };
    let rest: DeviceDiagFrame[] = [];
    // The ask carries the first frame; the rest of a clip follows once it is waiting.
    const pending = this.deps.asks.ask({
      peerId: deviceId,
      surfaceId: deviceId,
      timeoutMs,
      signal: stop.signal,
      frame: (requestId) => {
        const [first, ...others] = diagFrames(requestId, command, clip);
        rest = others;
        return first!;
      },
      stream: {
        types: ['diag_result'],
        onFrame: (f) => {
          got.chars += JSON.stringify(f).length;
          if (got.chars > DIAG_ANSWER_MAX_CHARS) {
            stop.abort(
              new DiagError(
                'device_answer_too_large',
                'the device sent more than an answer may hold',
              ),
            );
            return;
          }
          got.ok &&= f.ok;
          got.output += f.output;
          if (f.audio) got.audio.push(Buffer.from(f.audio, 'base64'));
          return !f.more;
        },
      },
    });
    for (const f of rest) {
      if (!this.deps.send(deviceId, f)) {
        stop.abort(new DiagError('device_offline', NOT_CONNECTED));
        break;
      }
    }
    const r = await pending;
    if (r.kind === 'offline') throw new DiagError('device_offline', NOT_CONNECTED);
    if (r.kind === 'timeout') {
      const late = `the device did not answer within ${Math.round(timeoutMs / 1000)} seconds`;
      throw new DiagError('device_timeout', late);
    }
    return {
      ok: got.ok,
      output: got.output,
      ...(got.audio.length > 0 ? { audio: Buffer.concat(got.audio) } : {}),
    };
  }
}

/** The frames that carry `command`: one, or one per chunk of `clip`, the last saying so. */
function diagFrames(requestId: string, command: string, clip?: Buffer): DeviceDiagFrame[] {
  if (!clip || clip.length === 0) return [{ type: 'diag', requestId, command }];
  const frames: DeviceDiagFrame[] = [];
  for (let off = 0; off < clip.length; off += DIAG_CLIP_CHUNK_BYTES) {
    const end = Math.min(off + DIAG_CLIP_CHUNK_BYTES, clip.length);
    frames.push({
      type: 'diag',
      requestId,
      command,
      audio: clip.subarray(off, end).toString('base64'),
      more: end < clip.length,
    });
  }
  return frames;
}
