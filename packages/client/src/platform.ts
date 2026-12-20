// What a surface supplies to the shared client code. Each surface configures it once, before
// anything that reads storage at import (toolsStore), by importing its own clientPlatform first.

import type { ErrorTitle, ToastCondition, WireEvent } from '@patch/wire';
import type { ChatPlatform } from './chat/persistence.js';

export interface KeyValueStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export type RenewOutcome =
  | { kind: 'renewed' }
  | { kind: 'refused'; reason: string }
  | { kind: 'failed'; reason: string };

/** What a surface does when the server cannot be used as it is. */
export interface ClientUpdate {
  /** The server refused this client's hello as too old. `retryMs`: dial again at that interval; null: stop dialling. */
  tooOld(): { retryMs: number | null };
  /** A frame of `frameType` could not be read: act on whichever side is behind (reload, update) and return the toast to show, or null for none. */
  unreadable(
    error: Error,
    frameType: string,
    serverVersion: string | undefined,
  ): { detail: string } | null;
  /** Applying received events to a store threw: the surface's copy may be short. */
  storeFailed(detail: string): void;
}

export interface ConnectionPlatform {
  socketUrl(): string;
  /** The hello this surface opens every socket with; `credential` is what `credential.load()` gave. */
  hello(credential: string): WireEvent;
  credential: {
    load(): string | null;
    renew(): Promise<RenewOutcome>;
    /** A credential not bound to this device's key binds it now, so it renews when it runs out. */
    ensureDeviceKey(protocol: number | undefined): Promise<unknown>;
    /** The server refused this surface for good, or it holds no credential (`neverLinked`). The surface goes to sign-in. */
    refused(reason: string, opts: { neverLinked: boolean }): void;
  };
  /** Whether the surface is in front of the user: a visible page, an active app. */
  appActive: {
    isActive(): boolean;
    subscribe(listener: (active: boolean) => void): () => void;
  };
  /** Wording for the server-too-old toasts: `device` or `phone`. */
  surfaceNoun: 'device' | 'phone';
  /** A toast the connection raises and later withdraws by `condition`. */
  report: {
    error(title: ErrorTitle, opts: { detail: string; condition?: ToastCondition }): void;
    endCondition(condition: ToastCondition): void;
  };
  clientUpdate: ClientUpdate;
}

export interface PlatformAdapter {
  storage: KeyValueStorage;
  /** A server path (`/api/...`) as the address this surface reaches it at; read per call. */
  serverUrl(path: string): string;
  chats: ChatPlatform;
  /** Set by `configureConnection` on surfaces that open the connection; the stores-only users leave it out. */
  connection?: ConnectionPlatform;
}

let adapter: PlatformAdapter | undefined;
const waiting: Array<() => void> = [];

export function configureClient(next: PlatformAdapter): void {
  adapter = next;
  for (const run of waiting.splice(0)) run();
}

/** Run `run` once the surface has been configured: now if it already is. For state that reads the adapter as it starts. */
export function whenConfigured(run: () => void): void {
  if (adapter) run();
  else waiting.push(run);
}

export function platform(): PlatformAdapter {
  if (!adapter) throw new Error('@patch/client used before configureClient()');
  return adapter;
}

/** The connection's composition root states what its surface needs, once, before the first dial. */
export function configureConnection(connection: ConnectionPlatform): void {
  platform().connection = connection;
}

export function connectionPlatform(): ConnectionPlatform {
  const connection = platform().connection;
  if (!connection)
    throw new Error('this surface supplied no connection platform to configureConnection()');
  return connection;
}
