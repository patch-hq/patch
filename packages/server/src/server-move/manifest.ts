import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DERIVED_FILE, SKIP_AT_TOP } from '@patch/wire/server-move-files';

/** The size of a folder, for the screen that asks before a large copy. A cheap walk: no hashing. */
export async function folderSize(dataDir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (dir: string, top: boolean): Promise<void> => {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if ((top && SKIP_AT_TOP.has(d.name)) || DERIVED_FILE.test(d.name)) continue;
      const abs = join(dir, d.name);
      if (d.isDirectory()) await walk(abs, false);
      else if (d.isFile()) {
        files += 1;
        bytes += (await lstat(abs)).size;
      }
    }
  };
  await walk(dataDir, true);
  return { files, bytes };
}

/** Read `length` bytes of a file from `offset`; fewer when the file ends first. */
export async function readRange(path: string, offset: number, length: number): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
