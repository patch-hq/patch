// A file the server keeps (an attachment, a tool result's image, an artifact) is
// read with the surface's credential. An element that shows one cannot send it,
// so the surface asks for a link first and hands the element that. Cards and
// messages carry the bare path (spec/01 § Links).

import { useEffect, useState } from 'react';
import { mediaApi } from '../rest/endpoints/media.js';

const FILE_PATH_RE =
  /^\/api\/(chats\/[^/?#]+\/(attachment|artifact|blob)|new-chat-drafts\/[^/?#]+\/attachment)\/[^/?#]+$/;
const ARTIFACT_PATH_RE = /^\/api\/chats\/([^/?#]+)\/artifact\/([^/?#]+)$/;
/** Ask again this long before a link stops, so one in use never runs out. */
const SPARE_MS = 60 * 60 * 1000;
const BATCH = 200;

interface Held {
  link: string;
  renewAt: number;
}

const held = new Map<string, Held>();
const asked = new Map<string, Promise<Held>>();
let queue: { path: string; done: (h: Held) => void; failed: (e: Error) => void }[] = [];

/** The path of a server file, and what else its address asked for; null for anything else. */
function parse(address: string): { path: string; query: URLSearchParams } | null {
  const at = address.indexOf('?');
  const path = at < 0 ? address : address.slice(0, at);
  if (!FILE_PATH_RE.test(path)) return null;
  const query = new URLSearchParams(at < 0 ? '' : address.slice(at + 1));
  // Chat records written before links expired carry `?sig=`; it opens nothing.
  query.delete('sig');
  query.delete('link');
  return { path, query };
}

/** The widest copy of an image the server draws (spec/01 § Links). */
const MAX_WIDTH = 2048;
const WIDTHS = [320, 480, 720, 960, 1440, MAX_WIDTH];

/**
 * `address` as a copy of the image about as wide as it is drawn: `width` in layout units on a screen of
 * `density` pixels to each. Rounded up to a width the server draws, so the copy keeps one address across small
 * changes of layout. An address the server does not resize is returned as it is.
 */
export function sizedUrl(address: string, width: number, density: number): string {
  if (!parse(address)) return address;
  const need = width * Math.max(1, density);
  const w = WIDTHS.find((each) => each >= need) ?? MAX_WIDTH;
  return `${address}${address.includes('?') ? '&' : '?'}w=${w}`;
}

/** The artifact a server address is the page of; null for any other address. */
export function artifactOf(address: string): { chatId: string; artifactId: string } | null {
  const m = ARTIFACT_PATH_RE.exec(parse(address)?.path ?? '');
  return m && { chatId: decodeURIComponent(m[1]!), artifactId: decodeURIComponent(m[2]!) };
}

function withQuery(link: string, query: URLSearchParams): string {
  const rest = query.toString();
  return rest === '' ? link : `${link}&${rest}`;
}

async function flush(): Promise<void> {
  const batch = queue.splice(0, BATCH);
  // Sent before the next batch is taken, so batches go in the order they were asked for.
  const request = mediaApi.mediaLinks(batch.map((q) => q.path));
  if (queue.length > 0) void flush();
  try {
    const { links, expiresAt } = await request;
    for (const q of batch) {
      const link = links[q.path];
      if (link === undefined) q.failed(new Error(`the server gave no link for ${q.path}`));
      else q.done({ link, renewAt: expiresAt - SPARE_MS });
    }
  } catch (e) {
    for (const q of batch) q.failed(e as Error);
  }
}

function ask(path: string): Promise<Held> {
  const waiting = asked.get(path);
  if (waiting) return waiting;
  const made = new Promise<Held>((done, failed) => {
    // Everything one render asks for goes in one request.
    if (queue.length === 0) queueMicrotask(() => void flush());
    queue.push({ path, done, failed });
  }).then(
    (h) => {
      held.set(path, h);
      asked.delete(path);
      return h;
    },
    (e: Error) => {
      asked.delete(path);
      throw e;
    },
  );
  asked.set(path, made);
  return made;
}

/** The address an element can load `address` from now, or null while a link is wanted. */
export function peekMediaLink(address: string): string | null {
  const file = parse(address);
  if (!file) return address;
  const have = held.get(file.path);
  return have && have.renewAt > Date.now() ? withQuery(have.link, file.query) : null;
}

/** The same, asking the server when it has to. Anything not a server file is returned as it is. */
export async function mediaLink(address: string): Promise<string> {
  const ready = peekMediaLink(address);
  if (ready !== null) return ready;
  const file = parse(address)!;
  return withQuery((await ask(file.path)).link, file.query);
}

/** An artifact's page with a link that may save its state; other addresses as `mediaLink`. */
export async function pageLink(address: string): Promise<string> {
  const artifact = artifactOf(address);
  if (!artifact) return mediaLink(address);
  const { url } = await mediaApi.viewArtifact(artifact.chatId, artifact.artifactId);
  return withQuery(url, parse(address)!.query);
}

/** `mediaLink` as state: `url` is null until it is ready, `error` if the server refused. */
export function useMediaLink(address: string | null | undefined): {
  url: string | null;
  error: string | null;
} {
  const [, setTick] = useState(0);
  const [failed, setFailed] = useState<{ address: string; error: string } | null>(null);
  const url = address == null ? null : peekMediaLink(address);
  const error = failed && failed.address === address ? failed.error : null;
  useEffect(() => {
    if (address == null) return;
    const file = parse(address);
    if (!file) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (): void => {
      mediaLink(address).then(
        () => {
          if (!live) return;
          setTick((n) => n + 1);
          timer = setTimeout(run, Math.max(held.get(file.path)!.renewAt - Date.now(), 60_000));
        },
        (e: Error) => live && setFailed({ address, error: e.message }),
      );
    };
    run();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [address]);
  return { url, error };
}

/** Forget every link: on sign-out, and between tests. */
export function clearMediaLinks(): void {
  held.clear();
  asked.clear();
  queue = [];
}
