// Every command the patch-cli skill tells an agent to run must exist.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProgram } from './helpers/runCli.js';

const here = dirname(fileURLToPath(import.meta.url));
const skillPath = join(here, '..', '..', 'host', 'skill', 'patch-cli', 'SKILL.md');

function documentedCommands(): string[][] {
  const text = readFileSync(skillPath, 'utf8');
  const out: string[][] = [];
  for (const block of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of block[1]!.split('\n')) {
      for (const seg of line.replace(/\s+#.*$/, '').split('|')) {
        const m = /^\s*patch\s+(.*)$/.exec(seg);
        if (!m) continue;
        const words: string[] = [];
        for (const w of m[1]!.trim().split(/\s+/)) {
          if (!/^[a-z][a-z-]*$/.test(w)) break;
          words.push(w);
        }
        if (words.length > 0) out.push(words);
      }
    }
  }
  return out;
}

// Words after the command path may be positional arguments (`chats get <id>`),
// so walk only while the current command has subcommands.
function resolves(words: string[]): boolean {
  let cmd = buildProgram();
  for (const w of words) {
    if (cmd.commands.length === 0) return true; // leaf: rest are arguments
    const next = cmd.commands.find((c) => c.name() === w || c.aliases().includes(w));
    if (!next) return false;
    cmd = next;
  }
  return true;
}

test('the skill documents at least one command', () => {
  assert.ok(documentedCommands().length > 10);
});

test('every command the patch-cli skill documents exists in the CLI', () => {
  const missing = documentedCommands()
    .filter((w) => !resolves(w))
    .map((w) => `patch ${w.join(' ')}`);
  assert.deepEqual([...new Set(missing)], []);
});
