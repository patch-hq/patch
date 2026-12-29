// Where this desktop app's Patch lives, and the credential it holds there
// (spec/05 § Desktop first run). Written once the first run has worked and read
// at every launch after; its absence IS the first run.
//
//   local   this Mac runs the server (and a host) itself, on a loopback port
//   remote  a server of the user's own, reached at its address
//   relay   a server reached only through a relay, via a loopback bridge
//
// NO FALLBACK: a file that is there and wrong is an error that names it, not a
// quiet return to the first run — which would strand whatever the file pointed at.

import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { PairingRelay } from '@patch/wire';
import { openAs, sealAs, sealedAs, writeWhole, type KeyStore } from '../key-store.js';

export type Connection =
  | { mode: 'local'; port: number }
  | { mode: 'remote'; server: string }
  | { mode: 'relay'; relay: PairingRelay; port: number };

export interface SavedConnection {
  connection: Connection;
  /** The desktop surface's credential on that server; null once signed out of it. */
  credential: string | null;
}

const validPort = (p: unknown): p is number =>
  Number.isInteger(p) && (p as number) > 0 && (p as number) < 65536;
const nonEmpty = (s: unknown): s is string => typeof s === 'string' && s.length > 0;

function valid(c: unknown): c is Connection {
  const o = c as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) return false;
  if (o['mode'] === 'local') return validPort(o['port']);
  if (o['mode'] === 'remote')
    return typeof o['server'] === 'string' && /^https?:\/\//.test(o['server']);
  if (o['mode'] === 'relay') {
    const r = o['relay'] as Record<string, unknown> | null;
    return (
      validPort(o['port']) &&
      typeof r === 'object' &&
      r !== null &&
      nonEmpty(r['url']) &&
      nonEmpty(r['channel']) &&
      nonEmpty(r['serverKey'])
    );
  }
  return false;
}

/** Three parts joined by dots. Nothing else this app seals has that shape. */
const isCredential = (s: unknown): s is string =>
  typeof s === 'string' && /^[\w-]+(\.[\w-]+){2}$/.test(s);

/**
 * One remembered connection on disk, sealed whole: a program that writes the file cannot
 * say which server the credential goes to (spec/10 § On the desktop).
 */
export interface SavedFile {
  read(): SavedConnection | null;
  write(saved: SavedConnection): void;
  forget(): void;
}

type Fields = Partial<Record<'connection' | 'credential' | 'sealed', unknown>>;

function parse(file: string, text: string): Fields {
  try {
    return JSON.parse(text) as Fields;
  } catch (e) {
    throw new Error(
      `${file} is not readable (${(e as Error).message}). Delete it to set Patch up again.`,
    );
  }
}

function described(file: string, { connection, credential }: Fields): SavedConnection {
  if (valid(connection) && (credential === null || nonEmpty(credential)))
    return { connection, credential };
  throw new Error(`${file} does not describe a connection. Delete it to set Patch up again.`);
}

export function savedFile(file: string, keyStore: KeyStore): SavedFile {
  return {
    write: (saved) =>
      writeWhole(
        file,
        JSON.stringify({ sealed: sealAs(keyStore, 'connection', JSON.stringify(saved)) }),
      ),
    forget: () => rmSync(file, { force: true }),
    read() {
      if (!existsSync(file)) return null;
      const { sealed } = parse(file, readFileSync(file, 'utf8'));
      if (!nonEmpty(sealed)) return described(file, {});
      return described(file, parse(file, openAs(keyStore, 'connection', sealed, file)));
    },
  };
}

/**
 * Seals a file from an app older than purposes as `savedFile` keeps it. `neverSealed`: this app has no device key
 * yet, so it may have kept the file in the clear; one that has a key sealed at least the credential.
 */
export function resealOlder(file: string, keyStore: KeyStore, neverSealed: boolean): void {
  if (!existsSync(file)) return;
  const kept = parse(file, readFileSync(file, 'utf8'));
  const opened = nonEmpty(kept.sealed) ? keyStore.open(kept.sealed, file) : null;
  if (opened !== null && sealedAs('connection', opened) !== null) return;
  const saved =
    opened === null
      ? neverSealed && kept
      : isCredential(opened)
        ? !neverSealed && { connection: kept.connection, credential: opened }
        : parse(file, opened);
  savedFile(file, keyStore).write(described(file, saved || {}));
}

/** What the window talks to: this host for a local or bridged server, else the server itself. */
export function originOf(c: Connection): string {
  return c.mode === 'remote' ? c.server.replace(/\/+$/, '') : `http://127.0.0.1:${c.port}`;
}
