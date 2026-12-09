// What a signed-in device is shown to judge "is this sign-in request genuine?".
// The asking device is not signed in, so its own label is only a claim; the
// time, address, place and network below are what the server saw.

import { z } from 'zod';

export const SignInPlace = z
  .object({
    city: z.string().nullable(),
    region: z.string().nullable(),
    country: z.string().nullable(),
    latitude: z.number(),
    longitude: z.number(),
    /** The network operator the address belongs to (an ISP, a company). */
    network: z.string().nullable(),
    timezone: z.string().nullable(),
  })
  .strict();
export type SignInPlace = z.infer<typeof SignInPlace>;

export const SignInContext = z
  .object({
    /** When the request reached the server (ms since epoch). */
    requestedAt: z.number(),
    /** The address the request came from, as the server saw it. */
    ip: z.string(),
    /** `surface-web`, `surface-mobile`, … as the asking device declared. */
    clientType: z.string(),
    /** The name of a device already signed in under the same identity, when there is one. */
    knownDevice: z.string().nullable(),
    /** Where the address is. Null when it could not be placed: `placeNote` says why. */
    place: SignInPlace.nullable(),
    placeNote: z.string().nullable(),
  })
  .strict();
export type SignInContext = z.infer<typeof SignInContext>;

/** "Bristol, England, United Kingdom" — whatever parts are known. */
export function signInPlaceName(place: SignInPlace): string {
  const parts: string[] = [];
  for (const p of [place.city, place.region, place.country]) {
    if (p !== null && p !== '' && !parts.includes(p)) parts.push(p);
  }
  return parts.join(', ');
}

export const MAP_TILE_SIZE = 256;
export const MAP_TILE_ZOOM = 9;

export interface MapTile {
  url: string;
  /** Position of the tile's top-left in the grid, in pixels. */
  left: number;
  top: number;
}

export interface MapGrid {
  tiles: MapTile[];
  /** Where the point sits in the grid, in pixels. */
  pointX: number;
  pointY: number;
  /** Grid width and height in pixels. */
  size: number;
}

/**
 * A 3×3 block of OpenStreetMap tiles centred on the point, so a surface can
 * show a map with no map library and no key. Show "© OpenStreetMap
 * contributors" beside it (the tile servers' usage policy).
 */
export function signInMapGrid(
  latitude: number,
  longitude: number,
  zoom: number = MAP_TILE_ZOOM,
): MapGrid {
  const n = 2 ** zoom;
  const lat = Math.max(-85.0511, Math.min(85.0511, latitude));
  const rad = (lat * Math.PI) / 180;
  const fx = ((longitude + 180) / 360) * n;
  const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const tx = Math.floor(fx);
  const ty = Math.floor(fy);
  const tiles: MapTile[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = (((tx + dx) % n) + n) % n;
      const y = ty + dy;
      if (y < 0 || y >= n) continue;
      tiles.push({
        url: `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`,
        left: (dx + 1) * MAP_TILE_SIZE,
        top: (dy + 1) * MAP_TILE_SIZE,
      });
    }
  }
  return {
    tiles,
    pointX: (fx - tx + 1) * MAP_TILE_SIZE,
    pointY: (fy - ty + 1) * MAP_TILE_SIZE,
    size: MAP_TILE_SIZE * 3,
  };
}

export interface SignInFact {
  label: string;
  value: string;
}

/**
 * The plain-text rows every surface lists under the question. The place and
 * its map are shown separately, so the first row is the time.
 */
export function signInFacts(ctx: SignInContext, now: number): SignInFact[] {
  const ago = Math.max(0, Math.floor((now - ctx.requestedAt) / 60_000));
  const clock = new Date(ctx.requestedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const facts: SignInFact[] = [
    { label: 'Asked', value: `${clock} · ${ago === 0 ? 'just now' : `${ago} min ago`}` },
    { label: 'Address', value: ctx.ip },
  ];
  if (ctx.place?.network != null) facts.push({ label: 'Network', value: ctx.place.network });
  facts.push({
    label: 'Device',
    value:
      ctx.knownDevice === null ? 'New to this account' : `Signed in before as ${ctx.knownDevice}`,
  });
  return facts;
}
