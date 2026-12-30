import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { writeAtomic } from '../shared-settings/store.js';

const base = { surfaceId: z.string().min(1), label: z.string(), addedAt: z.number().int() };

const Row = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.enum(['p256', 'ed25519']), publicKey: z.string().min(1) }).strict(),
  z
    .object({
      ...base,
      kind: z.literal('webauthn'),
      publicKey: z.string().min(1),
      credentialId: z.string().min(1),
      counter: z.number().int().nonnegative(),
      rpId: z.string().min(1),
    })
    .strict(),
]);
export type DeviceRow = z.infer<typeof Row>;
/** What a device proves it holds. */
export type NewKey =
  | Omit<Extract<DeviceRow, { kind: 'p256' | 'ed25519' }>, keyof typeof base>
  | Omit<Extract<DeviceRow, { kind: 'webauthn' }>, keyof typeof base>;

const File = z
  .object({ version: z.literal(1), setUp: z.boolean(), devices: z.array(Row) })
  .strict();

/**
 * The devices that can check themselves (spec/10 § Device check). A missing file means setup has never happened;
 * one that cannot be read is `broken` and is left as it is, never read as empty.
 */
export class CheckDevices {
  private rows: DeviceRow[] = [];
  private setUpDone = false;
  private unreadable = false;

  constructor(
    private readonly file: string,
    private readonly isRevoked: (surfaceId: string) => boolean,
    private readonly log: Pick<Logger, 'error' | 'info'>,
  ) {
    if (!existsSync(file)) return;
    try {
      const read = File.parse(JSON.parse(readFileSync(file, 'utf8')));
      this.rows = read.devices;
      this.setUpDone = read.setUp;
    } catch (err) {
      this.unreadable = true;
      log.error(
        { err, file },
        'the device check records cannot be read; every checked action is refused',
      );
    }
  }

  get broken(): boolean {
    return this.unreadable;
  }

  get setUp(): boolean {
    return this.setUpDone;
  }

  list(): DeviceRow[] {
    return this.rows.filter((r) => !this.isRevoked(r.surfaceId));
  }

  get(surfaceId: string): DeviceRow | undefined {
    return this.list().find((r) => r.surfaceId === surfaceId);
  }

  /** The first device: false when setup has happened already, so two racing for it cannot both win. */
  first(row: DeviceRow): boolean {
    if (this.unreadable || this.setUpDone) return false;
    this.write(true, [row]);
    return true;
  }

  add(row: DeviceRow): void {
    this.refuseWhenUnreadable();
    this.write(true, [...this.list().filter((r) => r.surfaceId !== row.surfaceId), row]);
  }

  setCounter(surfaceId: string, counter: number): void {
    this.refuseWhenUnreadable();
    this.write(
      this.setUpDone,
      this.list().map((r) =>
        r.surfaceId === surfaceId && r.kind === 'webauthn' ? { ...r, counter } : r,
      ),
    );
  }

  /** `patch-server device-check reset`: setup has never happened. */
  reset(): void {
    rmSync(this.file, { force: true });
    this.rows = [];
    this.setUpDone = false;
    this.unreadable = false;
    this.log.info({ file: this.file }, 'the device check was reset');
  }

  private refuseWhenUnreadable(): void {
    if (this.unreadable) throw new Error('the device check records cannot be read');
  }

  private write(setUp: boolean, rows: DeviceRow[]): void {
    writeAtomic(this.file, JSON.stringify({ version: 1, setUp, devices: rows }), 0o600);
    this.setUpDone = setUp;
    this.rows = rows;
  }
}
