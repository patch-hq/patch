// The URL a database worker loads a module of this package from, beside the file that asks. Built from the
// file's own path, not `import.meta.url`: a test that runs the server in a jsdom environment (the web app's
// real-stack tests) is given a URL that is not a file URL, and a worker cannot load from it.

import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** `names` as module URLs in `dir`, with the extension `file` has (`.ts` from source, `.js` once built). */
export function moduleUrls(dir: string, file: string, names: readonly string[]): string[] {
  const ext = extname(file);
  return names.map((name) => pathToFileURL(join(dir, `${name}${ext}`)).href);
}
