// A person on an app adds and removes trusted folders on a host, and the host reports the list (spec/04 § Folder trust).

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { FolderTrust } from '../src/folderTrust.js';
import { createHostAdmin } from '../src/link/hostAdmin.js';
import { describeHost } from '../src/host.js';

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'patch-trust-home-')));
  const trust = new FolderTrust(home, pino({ level: 'silent' }));
  const sent: WireEvent[] = [];
  const admin = createHostAdmin({
    hostId: 'h1',
    logger: pino({ level: 'silent' }),
    folderTrust: trust,
    describe: () => ({ type: 'host.host', hostId: 'h1' }) as never,
  } as never);
  const send = (e: WireEvent): void => void sent.push(e);
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-trust-folder-')));
  return {
    trust,
    sent,
    send,
    folder,
    admin: admin as Record<string, (e: unknown, s: typeof send) => void>,
  };
}

describe('trusted folders, by frame', () => {
  it('adds a folder to the list, and takes it off', () => {
    const { trust, admin, send, folder } = setup();
    admin['host.trusted_folder_add']!(
      { type: 'host.trusted_folder_add', hostId: 'h1', path: folder },
      send,
    );
    expect(trust.list()).toContain(folder);
    admin['host.trusted_folder_remove']!(
      { type: 'host.trusted_folder_remove', hostId: 'h1', path: folder },
      send,
    );
    expect(trust.list()).not.toContain(folder);
  });

  it('says so when the folder is not there to add or not on the list to remove', () => {
    const { admin, send, sent, folder } = setup();
    admin['host.trusted_folder_add']!(
      { type: 'host.trusted_folder_add', hostId: 'h1', path: `${folder}/nope` },
      send,
    );
    admin['host.trusted_folder_remove']!(
      { type: 'host.trusted_folder_remove', hostId: 'h1', path: folder },
      send,
    );
    expect(sent.map((e) => e.type)).toEqual(['chat.error', 'chat.error']);
  });

  it('is reported in the host description', () => {
    const input = {
      hostId: 'h1',
      hostName: 'h',
      hostVersion: '1',
      trustedFolders: ['/a'],
    } as never;
    expect(describeHost(input).trustedFolders).toEqual(['/a']);
  });
});
