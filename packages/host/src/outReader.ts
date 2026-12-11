import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './turnDir.js';
import { RUNNER_EXIT, RUNNER_OUT, type RunnerExit } from './turnRunner.js';

/** The most one read takes off the disk, so a long turn's backlog never holds the event loop. */
const READ_BYTES = 1024 * 1024;

export interface OutRead {
  /** What the runner recorded of claude's exit, when this read also reached the end of the file. */
  exit: RunnerExit | undefined;
  /** The file holds more than this read took. */
  more: boolean;
}

/**
 * The host's one view of what an agent said: the runner's `out.jsonl`, read by
 * byte offset. A turn is complete when every line has been read and `exit.json`
 * exists; the exit file is looked at BEFORE the lines, because the runner
 * writes it after the last one.
 */
export class OutReader {
  private fd: number | undefined;
  offset: number;
  private pending = Buffer.alloc(0);
  private readonly chunk = Buffer.allocUnsafe(READ_BYTES);

  constructor(
    private readonly dir: string,
    from = 0,
  ) {
    this.offset = from;
  }

  /** Hand each complete line written since the last read to `onLine`, with the offset just past it. */
  read(onLine: (line: string, end: number) => void): OutRead {
    const exited = existsSync(join(this.dir, RUNNER_EXIT));
    const fd = this.open();
    let more = false;
    if (fd !== undefined) {
      const n = readSync(fd, this.chunk, 0, READ_BYTES, this.offset + this.pending.length);
      more = n === READ_BYTES;
      let text = Buffer.concat([this.pending, this.chunk.subarray(0, n)]);
      let nl = text.indexOf(0x0a);
      while (nl !== -1) {
        this.offset += nl + 1;
        const line = text.subarray(0, nl).toString('utf8');
        text = text.subarray(nl + 1);
        onLine(line, this.offset);
        nl = text.indexOf(0x0a);
      }
      this.pending = text;
    }
    const exit = exited && !more ? readJson<RunnerExit>(join(this.dir, RUNNER_EXIT)) : undefined;
    return { exit, more };
  }

  close(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }

  private open(): number | undefined {
    if (this.fd === undefined && existsSync(join(this.dir, RUNNER_OUT)))
      this.fd = openSync(join(this.dir, RUNNER_OUT), 'r');
    return this.fd;
  }
}
