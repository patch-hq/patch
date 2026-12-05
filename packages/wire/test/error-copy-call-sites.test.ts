// Nothing but the error-copy module makes an error title. The type system
// already refuses a string where `pushError` wants an `ErrorTitle`; this test
// is the second lock, so a cast or a loosened signature cannot quietly bring
// the old habits back: no call site passes a template literal, a string
// literal, or a raw `.message` as the first argument of `pushError`.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SOURCE_DIRS = ['packages/web/src', 'apps/mobile/src', 'apps/mobile/app'];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

/** The first argument of every `pushError(` call in `src`, as written. */
function firstArgs(src: string): string[] {
  const out: string[] = [];
  const re = /\bpushError\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 0;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < src.length; i++) {
      const c = src[i]!;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) {
        if (depth === 0) break;
        depth--;
      } else if (c === ',' && depth === 0) break;
    }
    out.push(src.slice(start, i).trim());
  }
  return out;
}

describe('pushError call sites', () => {
  const offenders: string[] = [];
  let checked = 0;
  for (const d of SOURCE_DIRS) {
    for (const f of sourceFiles(join(ROOT, d))) {
      const src = readFileSync(f, 'utf8');
      for (const arg of firstArgs(src)) {
        if (arg === '' || /^\w+: /.test(arg)) continue; // a declaration such as `pushError(title: ErrorTitle…`
        checked++;
        // Whatever is left once the module's own calls are taken out must hold no text.
        const rest = arg.replace(/errorCopy\.\w+\([^)]*\)/g, '');
        const fromModule =
          arg.includes('errorCopy.') || // errorCopy.failed('archive'), errorCopy.title('x'), a ternary of them
          /^[\w.]*title$/.test(arg) || // a ready-made ErrorTitle: `human.title`, `refused.title`
          /^\w+$/.test(arg); // a variable holding one (typed ErrorTitle, so the compiler vouches for it)
        const builtInline = /[`'"]/.test(rest) || /\.message\b/.test(rest) || /String\(/.test(rest);
        if (!fromModule || builtInline)
          offenders.push(`${relative(ROOT, f)}: pushError(${arg.slice(0, 60)}`);
      }
    }
  }

  it('reads source files', () => {
    expect(checked).toBeGreaterThan(200);
  });

  it('never builds a title from a literal, a template or a raw error message', () => {
    expect(offenders).toEqual([]);
  });
});
