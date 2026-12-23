// Source-mode child entry: node does not map `.js` imports to `.ts`, so tsx is registered here
// before the real entry loads. A built child (`.js`) never comes through this file.

import { register } from 'tsx/esm/api';

register();
await import(process.argv[2]);
