import { askLocalServer } from '@patch/wire/local-server';
import { askAdministrator, type AdministratorsFolder } from '../administrator.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../local-admin.js';

/** `patch-server device-check reset`: asks the running server to forget every device, with the administrator vouching. */
export async function resetDeviceCheck(opts: {
  dataDir: string;
  administrator?: AdministratorsFolder;
}): Promise<void> {
  const { status, json } = await askLocalServer<{ ok?: true; message?: string }>(
    opts.dataDir,
    '/api/check/reset',
    {
      body: { code: askAdministrator(opts.administrator) },
      headers: { [LOCAL_ADMIN_HEADER]: readLocalAdminToken(opts.dataDir) },
    },
  );
  if (status !== 200) throw new Error(json.message ?? `the server answered ${status}`);
}
