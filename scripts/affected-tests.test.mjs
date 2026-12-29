import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  affectedTests,
  buildGraph,
  reachesAll,
  repoGraph,
  suiteSizes,
  unseenReaders,
} from './affected-tests.mjs';

const pkg = (name, deps = []) =>
  JSON.stringify({ name, dependencies: Object.fromEntries(deps.map((d) => [d, 'workspace:*'])) });
const REPO = {
  'packages/wire/package.json': pkg('@patch/wire'),
  'packages/wire/src/index.ts': "export * from './a.js';\nexport { b as bee } from './b.js';\n",
  'packages/wire/src/a.ts': 'export const a = 1;\n',
  'packages/wire/src/b.ts': 'export const b = 1;\n',
  'packages/host/package.json': pkg('@patch/host', ['@patch/wire']),
  'packages/host/vitest.config.ts': "setupFiles: ['./test-setup/zone.ts']",
  'packages/host/test-setup/zone.ts': "import '../src/zone.js';\n",
  'packages/host/src/zone.ts': 'export const zone = 1;\n',
  'packages/host/src/run.ts':
    "import { a } from '@patch/wire';\nimport type { T } from './t.js';\n",
  'packages/host/src/t.ts': 'export type T = string;\n',
  'packages/host/src/worker.ts': 'postMessage(1);\n',
  'packages/host/test/bee.test.ts': "import { bee } from '@patch/wire';\n",
  'packages/host/test/disk.test.ts':
    "readFileSync(new URL('../src/any.css', import.meta.url), 'utf8');\n",
  'packages/host/test/run.test.ts':
    "// like '../src/zone.js'\nimport { run } from '../src/run.js';\n",
  'packages/host/test/spawn.test.ts': "fork('../src/worker.js');\n",
  'packages/server/package.json': pkg('@patch/server', ['@patch/wire']),
  'packages/server/vitest.config.ts': '',
  'packages/server/src/app.ts': 'export const app = 1;\n',
  'packages/server/test/app.test.ts': "import { app } from '../src/app.js';\n",
  'packages/server/test/e2e/link.test.ts': "import '../../../host/src/worker.js';\n",
  'packages/server/test/scale/big.test.ts': "import '../../src/app.js';\n",
  'packages/web/package.json': pkg('@patch/web', ['@patch/wire']),
  'packages/web/vitest.config.ts': '',
  'packages/web/src/App.tsx': "import './app.css';\nexport const App = 1;\n",
  'packages/web/src/App.test.tsx': "import { App } from './App.js';\n",
  'packages/web/src/Other.test.tsx': "import { a } from '../../wire/dist/a.js';\n",
  'apps/mobile/package.json': pkg('@patch/mobile'),
  'apps/mobile/vitest.config.ts': "path.resolve(__dirname, '__tests__/stubs/rn.ts')",
  'apps/mobile/__tests__/stubs/rn.ts': 'export const View = 1;\n',
  'apps/mobile/__tests__/x.test.ts': "import '@/x';\n",
  'apps/mobile/src/x.ts': 'export {};\n',
  'packages/client/package.json': pkg('@patch/client', ['@patch/wire']),
  'packages/client/vitest.config.ts': '',
  'scripts/tool.mjs': 'export {};\n',
};
const graph = buildGraph(new Map(Object.entries(REPO)));
const run = (...changed) => affectedTests(graph, changed);
const NOTHING = {
  '@patch/host': [],
  '@patch/server': [],
  '@patch/web': [],
  '@patch/mobile': [],
  '@patch/client': [],
};
// The test that reads files off disk runs for every change to anything but documentation.
const DISK = { ...NOTHING, '@patch/host': ['test/disk.test.ts'] };
const ALL = Object.fromEntries(Object.keys(NOTHING).map((name) => [name, 'all']));

test('documentation runs nothing', () => {
  assert.deepEqual(run('deploy.md', 'spec/a.md', 'packages/web/README.md'), NOTHING);
});

test('a change runs the tests that import it, also from another package or its dist', () => {
  assert.deepEqual(run('packages/wire/src/a.ts'), {
    ...NOTHING,
    '@patch/host': ['test/disk.test.ts', 'test/run.test.ts'],
    '@patch/web': ['src/Other.test.tsx'],
  });
});

test('a name from an index is followed to its own file, through a rename', () => {
  assert.deepEqual(run('packages/wire/src/b.ts')['@patch/host'], [
    'test/bee.test.ts',
    'test/disk.test.ts',
  ]);
});

test('a name no file is seen to define leads to the whole index', () => {
  const files = new Map(Object.entries(REPO));
  files.set('packages/host/test/bee.test.ts', "import { odd } from '@patch/wire';\n");
  const got = affectedTests(buildGraph(files), ['packages/wire/src/a.ts'])['@patch/host'];
  assert.ok(got.includes('test/bee.test.ts'));
});

test('a file named by its path counts as imported; a type or a comment does not', () => {
  const got = run('packages/host/src/worker.ts');
  assert.deepEqual(got['@patch/host'], ['test/disk.test.ts', 'test/spawn.test.ts']);
  assert.deepEqual(got['@patch/server'], ['test/e2e/link.test.ts']);
  assert.deepEqual(run('packages/host/src/t.ts'), DISK);
});

test('a changed test runs itself, and a suite the unit run leaves out does not count', () => {
  assert.deepEqual(run('packages/web/src/App.test.tsx')['@patch/web'], ['src/App.test.tsx']);
  assert.deepEqual(run('packages/server/src/app.ts')['@patch/server'], ['test/app.test.ts']);
});

test('the test config, its setup and its stubs run their whole package', () => {
  assert.equal(run('packages/host/vitest.config.ts')['@patch/host'], 'all');
  assert.equal(run('packages/host/test-setup/zone.ts')['@patch/host'], 'all');
  assert.equal(run('apps/mobile/__tests__/stubs/rn.ts')['@patch/mobile'], 'all');
});

test('product code the setup loads is tried by at least one test', () => {
  assert.equal(run('packages/host/src/zone.ts')['@patch/host'].length, 1);
});

test('package.json and data files run the package and all that depend on it', () => {
  assert.deepEqual(run('packages/wire/package.json'), { ...ALL, '@patch/mobile': [] });
  assert.equal(run('packages/host/test/fixture.json')['@patch/host'], 'all');
});

test("a package's test data runs that package, and the tests elsewhere that read it", () => {
  const files = new Map(Object.entries(REPO));
  files.set('packages/wire/test/golden/index.ts', 'readFileSync(join(DIR, `${key}.txt`));\n');
  files.set('packages/wire/src/c.ts', '// kept in compat/contract.json\nexport const c = 1;\n');
  files.set('packages/host/test/c.test.ts', "import '../../wire/src/c.js';\n");
  files.set('packages/host/test/gold.test.ts', "import '../../wire/test/golden/index.js';\n");
  files.set('packages/server/test/named.test.ts', "read('contract.json');\n");
  const got = (...changed) => affectedTests(buildGraph(files), changed);
  assert.deepEqual(got('packages/wire/test/golden/prompts/a.txt'), {
    ...DISK,
    '@patch/host': ['test/disk.test.ts', 'test/gold.test.ts'],
  });
  // A comment that names it reads nothing.
  assert.deepEqual(got('packages/wire/compat/contract.json'), {
    ...DISK,
    '@patch/server': ['test/named.test.ts'],
  });
});

test('css, the native app and the release scripts run only the tests that lead to them', () => {
  assert.deepEqual(run('packages/web/src/app.css')['@patch/web'], ['src/App.test.tsx']);
  assert.deepEqual(run('apps/mobile/android/app/build.gradle'), DISK);
  assert.deepEqual(run('scripts/tool.mjs'), DISK);
  assert.deepEqual(run('site/index.html'), DISK);
  assert.deepEqual(run('release/a.pub'), DISK);
  assert.deepEqual(run('testing/cycle/run.sh'), DISK);
  assert.deepEqual(run('scripts/lib/browser-share.mjs'), DISK);
});

test("a small package's own test runs no other package's; what its tests share still does", () => {
  const files = new Map(Object.entries(REPO));
  files.set('packages/wire/test/a.test.ts', "import { a } from '../src/a.js';\n");
  files.set('packages/wire/test/loose.ts', 'export {};\n');
  const got = (...changed) => affectedTests(buildGraph(files), changed);
  assert.deepEqual(got('packages/wire/test/a.test.ts'), DISK);
  assert.deepEqual(got('packages/wire/test/gone.test.ts'), DISK);
  assert.deepEqual(got('packages/wire/test/loose.ts'), { ...ALL, '@patch/mobile': [] });
});

test('a deleted source file runs its package; a deleted test runs nothing of its own', () => {
  assert.equal(run('packages/web/src/Gone.tsx')['@patch/web'], 'all');
  assert.deepEqual(run('packages/web/src/Gone.test.tsx'), DISK);
});

test('a change to what every test runs on runs everything', () => {
  for (const f of [
    'pnpm-lock.yaml',
    'package.json',
    'tsconfig.base.json',
    'vitest.config.ts',
    'turbo.json',
    '.nvmrc',
    'some-new-root-file',
    'scripts/verify.mjs',
    'scripts/ci-plan.mjs',
    'scripts/affected-tests.mjs',
    'scripts/vitest/isolate-run.ts',
    'scripts/lib/is-main.mjs',
    '.github/workflows/test.yml',
    '.github/actions/ci-setup/action.yml',
  ]) {
    assert.ok(reachesAll(f), f);
    assert.deepEqual(run('packages/web/src/App.tsx', f), ALL, f);
  }
});

test('in this repository every suite is found, and a central file reaches them all', () => {
  const real = repoGraph();
  const sizes = suiteSizes(real);
  for (const [name, size] of Object.entries(sizes)) assert.ok(size > 100, `${name}: ${size}`);
  const got = affectedTests(real, ['packages/wire/src/events.ts']);
  for (const [name, tests] of Object.entries(got))
    assert.ok(tests === 'all' || tests.length > sizes[name] / 3, `${name}: ${tests.length}`);
});

test("a test that reads another package's files runs when they change", () => {
  // 29 December 2026: the skill field broke the rule this test holds, and its own checks were green.
  const real = repoGraph();
  const got = affectedTests(real, ['packages/web/src/routes/jobs/editor/SkillField.tsx']);
  assert.ok(got['@patch/client'].includes('test/loadStates.structure.test.ts'));
  assert.deepEqual(unseenReaders(real), []);
  const files = new Map(Object.entries(REPO));
  files.set(
    'packages/wire/test/rule.test.ts',
    "readFileSync(join(import.meta.dirname, '../../..', 'packages/web/src/App.tsx'));\n",
  );
  assert.deepEqual(unseenReaders(buildGraph(files)), ['packages/wire/test/rule.test.ts']);
});
