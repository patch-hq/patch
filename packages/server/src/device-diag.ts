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

interface Waiting {
  deviceId: string;
  ok: boolean;
  output: string;
  audio: Buffer[];
  chars: number;
  resolve: (a: DiagAnswer) => void;
  fail: (code: DiagError['code'], message: string) => void;
  timer: NodeJS.Timeout;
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

export class DeviceDiag {
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly deps: {
      /** Send a frame to a connected device; false when it is not connected. */
      send: (deviceId: string, frame: DeviceDiagFrame) => boolean;
      timeoutMs?: (command: string, clipBytes: number) => number;
    },
  ) {}

  /** Run `command`, with `clip` (PCM16 16 kHz mono) sent ahead of it when given. */
  run(deviceId: string, command: string, clip?: Buffer): Promise<DiagAnswer> {
    const requestId = randomBytes(8).toString('hex');
    const timeoutMs = (this.deps.timeoutMs ?? diagTimeoutMs)(command, clip?.length ?? 0);
    return new Promise<DiagAnswer>((resolve, reject) => {
      const fail: Waiting['fail'] = (code, message) => {
        clearTimeout(timer);
        this.waiting.delete(requestId);
        reject(new DiagError(code, message));
      };
      const late = `the device did not answer within ${Math.round(timeoutMs / 1000)} seconds`;
      const timer = setTimeout(() => fail('device_timeout', late), timeoutMs);
      timer.unref();
      const empty = { ok: true, output: '', audio: [], chars: 0 };
      this.waiting.set(requestId, { deviceId, ...empty, resolve, fail, timer });
      if (!this.sendAll(deviceId, requestId, command, clip))
        fail('device_offline', 'the device is not connected');
    });
  }

  private sendAll(deviceId: string, requestId: string, command: string, clip?: Buffer): boolean {
    if (!clip || clip.length === 0)
      return this.deps.send(deviceId, { type: 'diag', requestId, command });
    for (let off = 0; off < clip.length; off += DIAG_CLIP_CHUNK_BYTES) {
      const end = Math.min(off + DIAG_CLIP_CHUNK_BYTES, clip.length);
      const frame: DeviceDiagFrame = {
        type: 'diag',
        requestId,
        command,
        audio: clip.subarray(off, end).toString('base64'),
        more: end < clip.length,
      };
      if (!this.deps.send(deviceId, frame)) return false;
    }
    return true;
  }

  /** A device's answer, or a chunk of it. False when no request of that device's is waiting. */
  result(deviceId: string, frame: DeviceDiagResultFrame): boolean {
    const w = this.waiting.get(frame.requestId);
    if (!w || w.deviceId !== deviceId) return false;
    w.chars += JSON.stringify(frame).length;
    if (w.chars > DIAG_ANSWER_MAX_CHARS) {
      w.fail('device_answer_too_large', 'the device sent more than an answer may hold');
      return true;
    }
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
