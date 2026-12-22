import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { BackupStatus, NotifyEvent } from '@patch/wire';
import { BackupService } from '../backup/service.js';
import { backupStatus } from '../backup/state.js';
import { BLOBS_DIR, DATABASE_FILE } from '../store.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

const STATE_FILE = 'backup-state.json';

/** Scheduled snapshots of the database and its blobs. A snapshot that fails is raised on the bell. */
export function buildBackupArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
  notify: (event: NotifyEvent) => void,
): () => BackupStatus {
  const log = core.log.child({ component: 'backup' });
  const stateFile = join(core.accountDir, STATE_FILE);
  const service = new BackupService({
    settings: () => settings.current().backup,
    dataDir: core.accountDir,
    databasePath: DATABASE_FILE,
    blobsPath: BLOBS_DIR,
    stateFile,
    log,
    notify: async (event) => notify(event),
  });
  service.start();
  app.addHook('onClose', () => service.stop());
  return () => backupStatus(stateFile, settings.current().backup, core.accountDir, log);
}
