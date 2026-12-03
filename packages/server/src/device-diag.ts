// Diagnostics on a voice device (spec/16 § Diagnostics). The account owner
// sends one console command over the device's control socket; the device runs
// it and answers with `diag_result`, a capture arriving as further chunks of
// the same answer. This keeps the waiting requests and puts the chunks back
// together. NO FALLBACKS: an offline device, a silent one or an answer the
// device marks as failed is reported as exactly that.

import { randomBytes } from 'node:crypto';
import type { DeviceDiagFrame, DeviceDiagResultFrame } from '@patch/wire/device-control';

/** Longest a device may take to answer, beyond the time the command itself asks for. */
export const DIAG_ANSWER_MS = 20_000;
/** The longest any command may ask for (the firmware's own cap on `miclevel`). */
const DIAG_COMMAND_MAX_MS = 60_000;

export interface DiagAnswer {
  /** False when the device did not know the command or refused it. */
  ok: boolean;
  output: string;
  /** PCM16 16 kHz mono, when the command was a capture. */
  audio?: Buffer;
}

export class DiagError extends Error {
  constructor(
    readonly code: 'device_offline' | 'device_timeout',
    message: string,
  ) {
    super(message);
  }
}

interface Waiting {
  deviceId: string;
  ok: boolean;
  output: string;
  audio: Buffer[];
  resolve: (a: DiagAnswer) => void;
  timer: NodeJS.Timeout;
}

/**
 * How long to wait for `command`: the measurement it asks for (its first
 * number, in ms, for `miclevel`, `capture` and the like) plus the answer time.
 */
export function diagTimeoutMs(command: string): number {
  const n = /^\S+\s+(\d+)/.exec(command);
  const asked = n ? Math.min(Number(n[1]), DIAG_COMMAND_MAX_MS) : 0;
  return asked + DIAG_ANSWER_MS;
}

export class DeviceDiag {
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly deps: {
      /** Send a frame to a connected device; false when it is not connected. */
      send: (deviceId: string, frame: DeviceDiagFrame) => boolean;
      timeoutMs?: (command: string) => number;
    },
  ) {}

  run(deviceId: string, command: string): Promise<DiagAnswer> {
    const requestId = randomBytes(8).toString('hex');
    const timeoutMs = (this.deps.timeoutMs ?? diagTimeoutMs)(command);
    return new Promise<DiagAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        reject(
          new DiagError(
            'device_timeout',
            `the device did not answer within ${Math.round(timeoutMs / 1000)} seconds`,
          ),
        );
      }, timeoutMs);
      timer.unref();
      this.waiting.set(requestId, { deviceId, ok: true, output: '', audio: [], resolve, timer });
      if (!this.deps.send(deviceId, { type: 'diag', requestId, command })) {
        clearTimeout(timer);
        this.waiting.delete(requestId);
        reject(new DiagError('device_offline', 'the device is not connected'));
      }
    });
  }

  /** A device's answer, or a chunk of it. False when no request of that device's is waiting. */
  result(deviceId: string, frame: DeviceDiagResultFrame): boolean {
    const w = this.waiting.get(frame.requestId);
    if (!w || w.deviceId !== deviceId) return false;
    w.ok = w.ok && frame.ok;
    w.output += frame.output;
    if (frame.audio) w.audio.push(Buffer.from(frame.audio, 'base64'));
    if (frame.more) return true;
    clearTimeout(w.timer);
    this.waiting.delete(frame.requestId);
    w.resolve({
      ok: w.ok,
      output: w.output,
      ...(w.audio.length > 0 ? { audio: Buffer.concat(w.audio) } : {}),
    });
    return true;
  }
}
