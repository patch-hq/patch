#!/usr/bin/env node
// `pnpm test:realstack` — run the real-stack restart checklist and print a
// pass/fail table with the evidence each check saw. See
// packages/server/test/realstack/harness.ts for what is real in it.
//
//   pnpm test:realstack                run every check
//   pnpm test:realstack -t H1          only checks whose name matches (vitest -t)
//   REALSTACK_SKIP_BUILD=1 …           skip building the workspace packages
//   REALSTACK_KEEP=1 …                 keep each run's data under /tmp/prs for inspection
//   REALSTACK_REPORT_ONLY=1 …          rebuild the table from the last results without running
//
// Writes packages/server/test/realstack/.report/report.md (and one <id>.json per
// check). Exits 1 if any check fails — on main today most of them do.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reportDir = join(root, 'packages/server/test/realstack/.report');
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts }).status ?? 1;

const reportOnly = process.env.REALSTACK_REPORT_ONLY === '1';
if (!process.env.REALSTACK_SKIP_BUILD && !reportOnly) {
  const built = run('pnpm', [
    '--filter',
    '@patch/server^...',
    '--filter',
    '@patch/host^...',
    'build',
  ]);
  if (built !== 0) process.exit(built);
}
if (!reportOnly) rmSync(reportDir, { recursive: true, force: true });
mkdirSync(reportDir, { recursive: true });
const extra = process.argv.slice(2);
const status = reportOnly
  ? 0
  : run('pnpm', ['--filter', '@patch/server', 'test:realstack', ...extra]);

const results = existsSync(reportDir)
  ? readdirSync(reportDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(reportDir, f), 'utf8')))
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
  : [];

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const mark = (r) => (r.status === 'pass' ? 'PASS' : 'FAIL');
const lines = [];
lines.push('# Real-stack restart checklist', '');
lines.push(
  `Run ${new Date().toISOString()} — ${results.filter((r) => r.status === 'pass').length}/${results.length} pass`,
  '',
);
lines.push('| Check | Result | What it checks | Todoist |', '| --- | --- | --- | --- |');
for (const r of results) lines.push(`| ${r.id} | ${mark(r)} | ${r.title} | ${r.todoist} |`);
lines.push('', '## Evidence', '');
for (const r of results) {
  lines.push(`### ${r.id} ${mark(r)} — ${r.title}`, '');
  if (r.error) lines.push(`Failed: ${r.error}`, '');
  for (const e of r.evidence) lines.push(`- ${clip(e.replace(/\n/g, ' '), 600)}`);
  lines.push('');
}
writeFileSync(join(reportDir, 'report.md'), lines.join('\n'));

console.log('\n' + '─'.repeat(100));
console.log('Check  Result  What it checks');
for (const r of results) console.log(`${r.id.padEnd(6)} ${mark(r).padEnd(7)} ${clip(r.title, 84)}`);
console.log('─'.repeat(100));
for (const r of results.filter((x) => x.status !== 'pass')) {
  console.log(`\n${r.id} FAIL — ${clip(r.error ?? '', 300)}`);
  for (const e of r.evidence
    .filter((x) => !x.startsWith('server log') && !x.startsWith('host log'))
    .slice(0, 6)) {
    console.log(`   ${clip(e.replace(/\n/g, ' '), 220)}`);
  }
}
console.log(`\nReport: ${join(reportDir, 'report.md')}`);
process.exit(results.some((r) => r.status !== 'pass') || status !== 0 ? 1 : 0);
