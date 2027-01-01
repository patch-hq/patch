#!/usr/bin/env node
// host-asks-check — asking a peer something and waiting for its answer is done in ONE place per side: the core
// is packages/wire/src/peer-asks.ts, bound in packages/server/src/host-asks.ts, surface-asks.ts and
// device-control.ts for the server and in packages/host/src/server-asks.ts for the host. Outside those, a file may
// not correlate an incoming frame to a waiting promise by a request id.
//
// On the TypeScript AST, a file is found when both hold:
//   - it makes a promise to wait on (`new Promise`, `Promise.withResolvers`), and
//   - it uses a frame's `requestId` (`e.requestId`, `e['requestId']`, or a name bound from one by destructuring or
//     assignment, template and `+` keys included) to look something up (`.get`, `.has`, `.delete`, `x[id]`) or
//     as one side of a comparison with something that is not a literal.
// A file that does the second without a promise (a relay that forwards a frame and its answer between two hosts,
// a session found by the id a person quotes) is not waiting on anything and is not found.
//
// `EXEMPT` lists the files that look like this and are not an ask of a peer; each has its reason.
//
//   node scripts/host-asks-check.mjs

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMain } from './lib/is-main.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

const PERSON =
  "a person's decision on a tool call: raised to every surface, held until anyone answers (it survives a restart), never put to a peer";
const EXEMPT = new Map([
  ['packages/host/src/permission/announce.ts', PERSON],
  ['packages/host/src/permission/requests.ts', PERSON],
]);

const LOOKUPS = new Set(['get', 'has', 'delete']);
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const unwrap = (node) => {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
};

const propertyName = (name) =>
  name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : undefined;

/** `x.requestId` or `x['requestId']`. */
const readsRequestId = (node) => {
  node = unwrap(node);
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'requestId';
  return (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression) &&
    node.argumentExpression.text === 'requestId'
  );
};

const isLiteral = (node) => {
  node = unwrap(node);
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
};

/** The lines where `source` uses a frame's request id to find a waiting entry, and whether it waits on a promise. */
export function requestIdLookups(source) {
  const file = ts.createSourceFile('file.ts', source, ts.ScriptTarget.Latest, true);
  const ids = new Set();
  const visit = (node, fn) => {
    fn(node);
    ts.forEachChild(node, (child) => visit(child, fn));
  };

  // Names that hold a request id read off a frame.
  visit(file, (node) => {
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
      if ((propertyName(node.propertyName) ?? node.name.text) === 'requestId')
        ids.add(node.name.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      readsRequestId(node.initializer)
    ) {
      ids.add(node.name.text);
    }
  });

  const isId = (node) => {
    node = unwrap(node);
    if (ts.isTemplateExpression(node)) return node.templateSpans.some((s) => isId(s.expression));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return isId(node.left) || isId(node.right);
    }
    return readsRequestId(node) || (ts.isIdentifier(node) && ids.has(node.text));
  };

  const lines = [];
  let promises = false;
  const note = (node) => lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  visit(file, (node) => {
    if (ts.isNewExpression(node) && node.expression.getText(file) === 'Promise') promises = true;
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === 'withResolvers' && callee.expression.getText(file) === 'Promise') {
          promises = true;
        }
        if (LOOKUPS.has(callee.name.text) && node.arguments[0] && isId(node.arguments[0]))
          note(node);
      }
    } else if (ts.isElementAccessExpression(node)) {
      if (!readsRequestId(node) && isId(node.argumentExpression)) note(node);
    } else if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
      const { left, right } = node;
      if ((isId(left) && !isLiteral(right)) || (isId(right) && !isLiteral(left))) note(node);
    }
  });
  return { lines, promises };
}

/** Whether this source correlates an incoming frame to a waiting promise by request id. */
export const waitsByHand = (source) => {
  const { lines, promises } = requestIdLookups(source);
  return promises && lines.length > 0;
};

const SIDES = [
  {
    dir: 'packages/server/src',
    owner: new Set(['packages/server/src/host-asks.ts', 'packages/server/src/surface-asks.ts']),
    use: 'HostAsks, the surface asks or the device asks',
  },
  {
    dir: 'packages/host/src',
    owner: new Set(['packages/host/src/server-asks.ts']),
    use: 'ServerAsks',
  },
];

export function offenders() {
  return SIDES.flatMap(({ dir, owner }) =>
    execFileSync('git', ['ls-files', dir], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.tsx?$/.test(f) && !owner.has(f) && !EXEMPT.has(f))
      .filter((f) => waitsByHand(readFileSync(join(ROOT, f), 'utf8'))),
  ).sort();
}

/** An exemption for a file that no longer exists, or no longer looks like an ask, is stale. */
export function staleExemptions() {
  return [...EXEMPT.keys()].filter((f) => {
    try {
      return !waitsByHand(readFileSync(join(ROOT, f), 'utf8'));
    } catch {
      return true;
    }
  });
}

if (isMain(import.meta.url)) {
  const found = offenders();
  for (const f of found) {
    const { use } = SIDES.find(({ dir }) => f.startsWith(dir));
    console.error(
      `${f}: waits for a peer's answer by hand. Use ${use} (core: packages/wire/src/peer-asks.ts).`,
    );
  }
  const stale = staleExemptions();
  for (const f of stale)
    console.error(`${f}: exempt, but no longer looks like an ask. Remove it from EXEMPT.`);
  if (found.length > 0 || stale.length > 0) process.exit(1);
  console.log('host-asks-check: ok');
}
