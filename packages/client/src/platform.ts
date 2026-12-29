// What a surface supplies to the shared client code. Each surface configures it once, before
// anything that reads storage at import (toolsStore), by importing its own clientPlatform first.

import type { OutboxEntry, OutboxFile } from '@patch/outbox';
import type { AttachmentRef, ErrorTitle, ToastCondition, WireEvent } from '@patch/wire';
import type { LocalAttachment } from './chat/types.js';
import type { ChatPlatform } from './chat/persistence.js';
import type { AttachmentRegistry } from './drafts/attachmentStore.js';

export interface KeyValueStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
  /** Every stored key that starts with `prefix`. */
  keys(prefix: string): string[];
}

/** A toast the surface draws. */
export interface ToastPort {
  error(
    title: ErrorTitle,
    opts?: {
      detail?: string | Error;
      retry?: () => void;
      /** A named button in place of Retry, for a next step that is not a retry. */
      action?: { label: string; run: () => void };
    },
  ): void;
  ok(message: string): void;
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

/** The surface's bearer credential: what it holds, how it renews, and what it does when the server refuses it for good. */
export interface CredentialPlatform {
  load(): string | null;
  renew(): Promise<RenewOutcome>;
  /** A credential not bound to this device's key binds it now, so it renews when it runs out. */
  ensureDeviceKey(): Promise<unknown>;
  /** `message` signed with this device's key, base64url; null when it has none. */
  sign(message: string): string | null | Promise<string | null>;
  /** The server refused this surface for good, or it holds no credential (`neverLinked`). The surface goes to sign-in. */
  refused(reason: string, opts: { neverLinked: boolean }): void;
}

/** A file an upload carries: a web `Blob`, or a file on the phone's disk. */
export type FileSource = Blob | { uri: string; mimeType: string };

/** What a request carries as its body. */
export type RequestBody = NonNullable<RequestInit['body']>;

/** A file to upload, under the name the server is told. */
export interface UploadFile {
  name: string;
  source: FileSource;
}

export interface UploadPart extends UploadFile {
  field: string;
}

/** What the REST client needs of a surface where the platforms genuinely differ. */
export interface RestPlatform {
  /** Which surface a voice request says it comes from. */
  surfaceKind: 'web' | 'mobile';
  /** The body of a multipart POST and the headers it needs; throws on a source this surface cannot read. */
  multipart(
    fields: Record<string, string>,
    parts: UploadPart[],
  ): Promise<{ body: RequestBody; headers: Record<string, string> }>;
  /** A `fetch` whose response body can be read as it arrives. */
  streamFetch: typeof fetch;
  /** Whether XMLHttpRequest, which reports how much of a body has gone, reaches the server: not through a relay, which carries only `fetch`. */
  reportsUploads(): boolean;
}

export interface ConnectionPlatform {
  socketUrl(): string;
  /** The hello this surface opens every socket with; `credential` is what `credential.load()` gave. */
  hello(credential: string): WireEvent;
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

/** What delivery needs of a surface. Set by the module that owns the surface's files and sends, so a surface that never sends does not load them. */
export interface DeliveryPlatform {
  /** Send on the surface's one connection; throws while there is none. */
  send(event: WireEvent): void;
  outbox: OutboxPlatform;
}

/** What the outbox needs of a surface: its files and how they are read, uploaded and drawn. */
export interface OutboxPlatform {
  /** `progress` is told how much of this file has gone, 0 to 1, while it goes. */
  upload(
    entry: OutboxEntry,
    file: OutboxFile,
    signal: AbortSignal,
    progress: (fraction: number) => void,
  ): Promise<AttachmentRef>;
  /** Move the files of `entry.draftId` onto the chat; the refs of those already uploaded, by key. */
  promote(entry: OutboxEntry, signal: AbortSignal): Promise<Record<string, AttachmentRef>>;
  /** The entry has left the outbox: drop what the surface kept for it. */
  release?(entry: OutboxEntry): void | Promise<void>;
  /** The files of an entry that has not finished uploading, as the transcript draws them. */
  localAttachments(entry: OutboxEntry): LocalAttachment[];
}

/** What drafts need of a surface: the attachment store built over its files, and whether something else still needs a draft with no text. */
export interface DraftsPlatform {
  attachments: AttachmentRegistry;
  /** A dictation is still speaking into the new-chat draft `id`. */
  holds(id: string): boolean;
  /** Where the new-chat screen opens on the draft `id`. */
  newChatRoute(id: string): string;
}

export interface PlatformAdapter {
  storage: KeyValueStorage;
  /** Where device copies of served files live, when `storage` is too small for them (web's localStorage). */
  copyStorage?: KeyValueStorage;
  toast: ToastPort;
  /** A server path (`/api/...`) as the address this surface reaches it at; read per call. */
  serverUrl(path: string): string;
  credential: CredentialPlatform;
  rest: RestPlatform;
  chats: ChatPlatform;
  /** Set by `configureConnection` on surfaces that open the connection; the stores-only users leave it out. */
  connection?: ConnectionPlatform;
  /** Set by `configureDelivery`. */
  delivery?: DeliveryPlatform;
  /** Set by `configureDrafts`. */
  drafts?: DraftsPlatform;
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

export function configureDelivery(delivery: DeliveryPlatform): void {
  platform().delivery = delivery;
}

export function configureDrafts(drafts: DraftsPlatform): void {
  platform().drafts = drafts;
}

export function draftsPlatform(): DraftsPlatform {
  const drafts = platform().drafts;
  if (!drafts) throw new Error('this surface supplied no drafts platform to configureDrafts()');
  return drafts;
}

export function deliveryPlatform(): DeliveryPlatform {
  const delivery = platform().delivery;
  if (!delivery)
    throw new Error('this surface supplied no delivery platform to configureDelivery()');
  return delivery;
}

export function credentialPlatform(): CredentialPlatform {
  return platform().credential;
}

export function restPlatform(): RestPlatform {
  return platform().rest;
}

export function connectionPlatform(): ConnectionPlatform {
  const connection = platform().connection;
  if (!connection)
    throw new Error('this surface supplied no connection platform to configureConnection()');
  return connection;
}
