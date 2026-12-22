// `node --import <this> --test ...`: isolates the run before any test process starts.
import { isolate } from './isolate.mjs';

const restore = isolate();
process.on('exit', restore);
