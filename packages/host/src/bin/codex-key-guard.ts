#!/usr/bin/env node
// Codex runs this before each tool call (`codexKeyGuard.ts`): the call arrives on stdin, and exit code 2
// refuses it with what is written to stderr. It loads nothing else of the host, since every call waits for it.

import { readFileSync } from 'node:fs';
import { CODEX_KEY_GUARD_ENV, reachesHostKeys, type CodexKeyGuardSettings } from '../keyGuard.js';

const { patchHome, refusal } = JSON.parse(
  process.env[CODEX_KEY_GUARD_ENV] ?? '',
) as CodexKeyGuardSettings;
const call = JSON.parse(readFileSync(0, 'utf8')) as {
  tool_name: string;
  tool_input: unknown;
  cwd: string;
};
if (
  reachesHostKeys(call.tool_name, call.tool_input, { patchHome, cwd: call.cwd, cwdUnsure: true })
) {
  process.stderr.write(refusal);
  process.exitCode = 2;
}
