// What agents are doing to files on this host (spec/02 § Agent changes). The
// host sees every Edit, Write and NotebookEdit tool call, so it is the one that
// knows a file is being written: it says so when the call starts and when it
// finishes, and keeps the paths touched lately for a surface to read on load.

import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import { HostFileChange, type WireEvent } from '@patch/wire';
import { writeFileAtomicSync } from '../atomicWrite.js';

/** The list keeps this many paths, newest first, one entry each. */
export const AGENT_CHANGES_MAX = 200;

const PATH_ARG: Readonly<Record<string, string>> = {
  Edit: 'file_path',
  Write: 'file_path',
  NotebookEdit: 'notebook_path',
};

export interface AgentChangesOptions {
  hostId: string;
  /** Where the list is kept between runs. */
  statePath: string;
  /** A relative path in a tool call is relative to its chat's folder. */
  folderOf: (chatId: string) => string | undefined;
  emit: (event: WireEvent) => void;
  now: () => number;
  logger: Logger;
}

export class AgentChanges {
  private recent: HostFileChange[];
  /** `chatId:callId` → the path its tool call is writing. */
  private readonly inFlight = new Map<string, string>();

  constructor(private readonly opts: AgentChangesOptions) {
    this.recent = this.load();
  }

  /** Newest first. */
  list(): readonly HostFileChange[] {
    return this.recent;
  }

  /** A tool call started. Only the file-writing tools are of interest. */
  toolStarted(chatId: string, tool: string, callId: string, args: Record<string, unknown>): void {
    const path = this.pathOf(chatId, tool, args);
    if (path === null) return;
    this.inFlight.set(`${chatId}:${callId}`, path);
    this.record(chatId, path, 'editing');
  }

  /** The matching result, whether the edit landed or not: either way the file is no longer being written. */
  toolFinished(chatId: string, callId: string): void {
    const key = `${chatId}:${callId}`;
    const path = this.inFlight.get(key);
    if (path === undefined) return;
    this.inFlight.delete(key);
    this.record(chatId, path, 'done');
  }

  /** The chat's run is over: a call it never got a result for is not writing any more. */
  runEnded(chatId: string): void {
    for (const [key, path] of [...this.inFlight]) {
      if (!key.startsWith(`${chatId}:`)) continue;
      this.inFlight.delete(key);
      this.record(chatId, path, 'done');
    }
  }

  private pathOf(chatId: string, tool: string, args: Record<string, unknown>): string | null {
    const arg = PATH_ARG[tool];
    const given = arg === undefined ? undefined : args[arg];
    if (typeof given !== 'string' || given === '') return null;
    if (isAbsolute(given)) return normalize(given);
    const folder = this.opts.folderOf(chatId);
    return folder === undefined ? null : join(folder, given);
  }

  private record(chatId: string, path: string, state: HostFileChange['state']): void {
    const change: HostFileChange = { path, chatId, state, at: this.opts.now() };
    this.recent = [change, ...this.recent.filter((c) => c.path !== path)].slice(
      0,
      AGENT_CHANGES_MAX,
    );
    this.opts.emit({ type: 'patch.host_file_activity', hostId: this.opts.hostId, ...change });
    if (state === 'done') this.save();
  }

  /** Only finished changes are kept: nothing is being edited when the host starts. */
  private save(): void {
    try {
      writeFileAtomicSync(
        this.opts.statePath,
        JSON.stringify(this.recent.filter((c) => c.state === 'done')),
      );
    } catch (err) {
      this.opts.logger.error({ err, path: this.opts.statePath }, 'agent changes: could not save');
    }
  }

  /** The list is re-derivable, so an unreadable one is reported and replaced rather than stopping the host. */
  private load(): HostFileChange[] {
    let raw: string;
    try {
      raw = readFileSync(this.opts.statePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      this.opts.logger.error(
        { err, path: this.opts.statePath },
        'agent changes: unreadable, starting empty',
      );
      return [];
    }
    try {
      return z.array(HostFileChange).max(AGENT_CHANGES_MAX).parse(JSON.parse(raw));
    } catch (err) {
      this.opts.logger.error(
        { err, path: this.opts.statePath },
        'agent changes: corrupt, starting empty',
      );
      return [];
    }
  }
}
