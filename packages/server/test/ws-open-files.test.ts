// Which files a host is told are open (spec/02 § Open files).

import { beforeEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import type { ConnectedSurface } from '../src/areas/connections.js';
import { OpenFiles } from '../src/ws/open-files.js';

const conn = (surfaceId: string): ConnectedSurface => ({ surfaceId }) as ConnectedSurface;

let online: Set<string>;
let told: { hostId: string; paths: string[] }[];
let open: OpenFiles;

beforeEach(() => {
  online = new Set(['h1', 'h2']);
  told = [];
  open = new OpenFiles({
    isOnline: (hostId) => online.has(hostId),
    sendTo: (hostId: string, _surfaceId: string, event: WireEvent) => {
      if (event.type !== 'patch.host_files.open') throw new Error(`unexpected ${event.type}`);
      told.push({ hostId, paths: event.paths });
      return true;
    },
  });
});

describe('OpenFiles', () => {
  it('tells a host the files open on it across every connection, each once', () => {
    open.set(conn('a'), 'h1', ['/x', '/y']);
    open.set(conn('b'), 'h1', ['/y', '/z']);
    expect(told.at(-1)).toEqual({ hostId: 'h1', paths: ['/x', '/y', '/z'] });
  });

  it('keeps two windows of one surface apart, and drops the files of the one that closes', () => {
    const first = conn('a');
    open.set(first, 'h1', ['/x']);
    open.set(first, 'h2', ['/other']);
    open.set(conn('a'), 'h1', ['/y']);
    told = [];
    open.gone(first);
    expect(told).toEqual([
      { hostId: 'h1', paths: ['/y'] },
      { hostId: 'h2', paths: [] },
    ]);
  });

  it('says it again to a host that returns, and nothing to one with no open files', () => {
    online.delete('h1');
    open.set(conn('a'), 'h1', ['/x']);
    expect(told).toEqual([]);
    online.add('h1');
    open.hostReturned('h1');
    open.hostReturned('h2');
    expect(told).toEqual([{ hostId: 'h1', paths: ['/x'] }]);
  });

  it('a connection that opened nothing leaves nothing behind', () => {
    open.gone(conn('a'));
    expect(told).toEqual([]);
  });
});
