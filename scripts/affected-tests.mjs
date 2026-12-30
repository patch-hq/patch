// Which test files a diff can affect, by following imports back from the files it changes.
//
// Only for the suites in SUITES. Where imports do not tell the whole story the answer is
// wider, never narrower:
//   - a change to what every suite runs on (the lockfile, the root config, this gate) runs
//     everything
//   - a changed file that is not code (package.json, a fixture) runs its whole package and
//     every package that depends on it. Only what no test can load (css, the native app, the
//     release scripts, the website) runs just the tests that reach a file naming it
//   - data a package keeps for its tests runs that package, and of the others the tests that
//     reach a file naming it, or the code beside it that reads it
//   - code outside the product source that no test imports (a config, a stub) runs its whole
//     package and its dependents too
//   - a package's test config, and the test setup it names, run that whole package
//   - a test that reads the repository's own files off disk always runs
// A name imported from a package's index is followed to the file that defines it, and to the
// whole index when that file cannot be told. Main runs every test before it publishes, so what
// this misses stops a release rather than reaching anyone.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path/posix';

/**
 * The suites worth splitting: where each lives, its test files, and its product source. A package
 * whose tests read another package's files off disk has to be one, however small: turbo's
 * --affected cannot see that, so such a test would not run for the change that breaks it.
 */
export const SUITES = {
  '@patch/host': { dir: 'packages/host', tests: /^test\/.*\.test\.ts$/, source: /^src\// },
  '@patch/server': {
    dir: 'packages/server',
    tests: /^test\/(?!realstack\/|scale\/).*\.test\.ts$/,
    source: /^src\//,
  },
  '@patch/web': {
    dir: 'packages/web',
    tests: /^src\/.*\.test\.tsx?$/,
    source: /^(src\/(?!__tests__\/)|e2e\/)/,
  },
  '@patch/mobile': {
    dir: 'apps/mobile',
    tests: /^__tests__\/.*\.test\.tsx?$/,
    source: /^(src|app)\//,
  },
  '@patch/client': { dir: 'packages/client', tests: /^test\/.*\.test\.ts$/, source: /^src\// },
};

const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const LITERAL = /['"`]((?:\.\.?\/|@\/|@patch\/)[^'"`\n$]+)['"`]/g;
const NAMED =
  /^(import|export)\s+(type\s+)?(?:[\w$]+\s*,\s*)?(\{[^}]*\}|\*)\s*from\s*['"]([^'"]+)['"]/gm;
// Only after a space or at the start of a line, so not the // of an address or the /* of a glob.
const COMMENT = /(^|\s)(?:\/\/.*$|\/\*[\s\S]*?\*\/)/gm;
const DEFINES =
  /^export\s+(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|function\*?|class|enum|type|interface)\s+(\w+)/gm;

/** Outside the packages, what a unit test only meets by naming it. All else there is for every test. */
const TOOLING = /^(scripts|\.github|site|release|testing)\/|^eslint\.config\.mjs$/;
const GATE =
  /^scripts\/(vitest|test-isolation|lib)\/|^scripts\/(ci-|affected-tests|verify\.|failed-test)|^\.github\/(workflows\/test\.yml|actions\/)/;
/** Only says which runner takes a browser spec: no unit test runs differently for it. */
const NOT_GATE = 'scripts/lib/browser-share.mjs';
/** Inside a package, data that only tests read. */
const TEST_DATA = /^packages\/[^/]+\/(test|compat)\//;
const DOCS = /^(spec|docs|design)\/|\.md$/;
/** Inside a package, what no unit test loads: vitest leaves css out, and the native app is Gradle's. */
const UNLOADED = /\.css$|^apps\/mobile\/(android|ios|maestro)\//;

/** Does this change reach every test of every suite? */
export const reachesAll = (path) =>
  !DOCS.test(path) &&
  !/^(packages|apps)\//.test(path) &&
  path !== NOT_GATE &&
  (GATE.test(path) || !TOOLING.test(path));

/** Does this test look at the repository's own files? */
const readsRepo = (text) =>
  /\b(readFile|readdir|glob)(Sync)?\(|import\.meta\.glob/.test(text) &&
  /import\.meta\.(url|dirname|glob)|__dirname|process\.cwd\(\)/.test(text);

/**
 * @param {Map<string, string>} files every code file under packages/, apps/ and scripts/, and
 *   every package.json, path to text
 */
export function buildGraph(files) {
  const packages = new Map();
  for (const [path, text] of files) {
    if (!/^(packages|apps)\/[^/]+\/package\.json$/.test(path)) continue;
    const json = JSON.parse(text);
    packages.set(json.name, {
      dir: dirname(path),
      deps: Object.keys({ ...json.dependencies, ...json.devDependencies }),
    });
  }
  const resolve = (path) => {
    // A test may name a package's build output: the source it is built from.
    const at = normalize(path).replace(/\/dist\//, '/src/');
    const stem = at.replace(CODE, '');
    return [
      at,
      ...['.ts', '.tsx', '.mts', '.mjs', '.js', '.cjs'].map((x) => stem + x),
      `${at}/index.ts`,
      `${at}/index.tsx`,
    ].find((p) => files.has(p));
  };
  const target = (from, spec) => {
    if (spec.startsWith('.')) return resolve(join(dirname(from), spec));
    const own = from.split('/').slice(0, 2).join('/');
    if (spec.startsWith('@/')) return resolve(join(own, spec.slice(2)));
    const [, name, sub] = /^(@patch\/[\w-]+)(\/.*)?$/.exec(spec) ?? [];
    const pkg = packages.get(name);
    return pkg && resolve(`${pkg.dir}/src${sub ?? '/index'}`);
  };
  const names = (braces) =>
    braces
      .slice(1, -1)
      .replace(/\/\/.*$/gm, '')
      .split(',')
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith('type '))
      .map((n) => n.split(/\s+as\s+/));

  const definitions = new Map();
  const defines = (path) => {
    if (!definitions.has(path))
      definitions.set(path, new Set([...files.get(path).matchAll(DEFINES)].map((m) => m[1])));
    return definitions.get(path);
  };
  const reexports = new Map();
  const reexportsOf = (path) => {
    if (!reexports.has(path))
      reexports.set(
        path,
        [...files.get(path).matchAll(NAMED)]
          .filter(([, kind, type]) => kind === 'export' && !type)
          .map(([, , , what, spec]) => ({
            // The name each is exported under, to the name it has in the file it comes from.
            as: what === '*' ? null : new Map(names(what).map((n) => [n.at(-1), n[0]])),
            to: target(path, spec),
          }))
          .filter(({ to }) => to),
      );
    return reexports.get(path);
  };
  const found = new Map();
  /** The file that defines `name`, exported by `path` itself or through its re-exports. */
  const definer = (path, name) => {
    if (defines(path).has(name)) return path;
    const lookup = `${path} ${name}`;
    if (found.has(lookup)) return found.get(lookup);
    // Set first, so that files re-exporting each other end here.
    found.set(lookup, undefined);
    let at;
    for (const { as, to } of reexportsOf(path)) {
      if (as === null) at = definer(to, name);
      else if (as.has(name)) at = definer(to, as.get(name)) ?? to;
      if (at) break;
    }
    found.set(lookup, at);
    return at;
  };

  const importers = new Map();
  const uses = new Map();
  const add = (from, to) => {
    if (!to || to === from) return;
    if (!importers.has(to)) importers.set(to, new Set());
    importers.get(to).add(from);
    if (!uses.has(from)) uses.set(from, new Set());
    uses.get(from).add(to);
  };
  for (const [path, text] of files) {
    if (!CODE.test(path)) continue;
    // Any quoted path counts, not only an import's: mocks, workers and spawned scripts too.
    const rest = text.replace(COMMENT, '$1').replace(NAMED, (whole, kind, type, what, spec) => {
      if (type) return '';
      if (kind === 'export' || what === '*' || !spec.startsWith('@patch/')) return whole;
      const index = target(path, spec);
      if (index) for (const [name] of names(what)) add(path, definer(index, name) ?? index);
      return '';
    });
    for (const [, spec] of rest.matchAll(LITERAL)) add(path, target(path, spec));
  }

  /** `name` and every package that depends on it, directly or not. */
  const dependents = (name) => {
    const all = new Set([name]);
    for (const p of all)
      for (const [other, { deps }] of packages) if (deps.includes(p)) all.add(other);
    return all;
  };
  return { files, packages, importers, uses, resolve, dependents };
}

/** A package's test config, with the setup, stubs and helpers it names. */
function harness({ files, resolve, uses }, { dir, source }) {
  const config = `${dir}/vitest.config.ts`;
  const text = files.get(config);
  if (text === undefined) throw new Error(`affected-tests: no ${config}`);
  const named = [...text.matchAll(/['"]([\w@./-]+\.tsx?)['"]/g)]
    .map(([, p]) => resolve(join(dir, p)))
    .filter(Boolean);
  const all = new Set([config, ...named]);
  for (const f of all)
    for (const to of uses.get(f) ?? [])
      if (to.startsWith(`${dir}/`) && !source.test(to.slice(dir.length + 1))) all.add(to);
  return { all, named };
}

/** The code that reads a data file: what names it, and the code in the nearest folder that has any. */
function readersOf(files, path) {
  const code = [...files].filter(([f]) => CODE.test(f));
  const readers = code.filter(([, text]) => text.replace(COMMENT, '$1').includes(basename(path)));
  for (let dir = dirname(path); dir.includes('/'); dir = dirname(dir)) {
    const beside = code.filter(([f]) => dirname(f) === dir);
    if (beside.length > 0) return [...readers, ...beside].map(([f]) => f);
  }
  return readers.map(([f]) => f);
}

/**
 * @returns {Record<string, 'all' | string[]>} for each suite, every test or the files to run,
 *   relative to its package
 */
export function affectedTests(graph, changed) {
  const { files, packages, importers, dependents } = graph;
  const suites = Object.entries(SUITES);
  const isTest = (path) =>
    suites.some(
      ([, s]) => path.startsWith(`${s.dir}/`) && s.tests.test(path.slice(s.dir.length + 1)),
    );
  const reach = (start) => {
    const seen = new Set([start]);
    for (const f of seen) for (const by of importers.get(f) ?? []) seen.add(by);
    return seen;
  };

  const whole = new Set();
  const reached = new Set();
  const everything = (name) => {
    for (const p of dependents(name)) whole.add(p);
  };
  const relevant = changed.filter((f) => !DOCS.test(f));
  if (relevant.some(reachesAll)) return Object.fromEntries(suites.map(([name]) => [name, 'all']));
  for (const path of relevant) {
    if (UNLOADED.test(path) || TOOLING.test(path)) {
      // The website's names (index.html) are everywhere, so there the folder counts too.
      const named = path.startsWith('site/') ? path.split('/').slice(-2).join('/') : basename(path);
      const by = [...files].filter(([, text]) => text.includes(named));
      for (const [f] of [...by, [path]]) for (const x of reach(f)) reached.add(x);
      continue;
    }
    const [name, pkg] = [...packages].find(([, p]) => path.startsWith(`${p.dir}/`)) ?? [];
    // Not a workspace package (apps/tv): no suite here can see it.
    if (!name) continue;
    if (!CODE.test(path) && TEST_DATA.test(path)) {
      whole.add(name);
      for (const f of readersOf(files, path)) for (const x of reach(f)) reached.add(x);
      continue;
    }
    if (!CODE.test(path)) {
      everything(name);
      continue;
    }
    if (!files.has(path)) {
      // Deleted. A test that is gone has nothing to run; anything else may be found by path.
      if (!TEST.test(path)) everything(name);
      continue;
    }
    const by = reach(path);
    for (const f of by) reached.add(f);
    const product = (SUITES[name]?.source ?? /^src\//).test(path.slice(pkg.dir.length + 1));
    // A test of a small package runs with its package (turbo's --affected), and is no one else's.
    if (!product && !TEST.test(path) && ![...by].some(isTest)) everything(name);
  }

  const result = {};
  for (const [name, suite] of suites) {
    const { all, named } = harness(graph, suite);
    if (whole.has(name) || relevant.some((f) => all.has(f))) {
      result[name] = 'all';
      continue;
    }
    const tests = [...files]
      .filter(([f]) => f.startsWith(`${suite.dir}/`))
      .filter(([f]) => suite.tests.test(f.slice(suite.dir.length + 1)));
    const run = tests
      .filter(([f, text]) => reached.has(f) || (relevant.length > 0 && readsRepo(text)))
      .map(([f]) => f);
    // Every test loads the setup, so one is enough to show that product code broke it.
    if (run.length === 0 && named.some((f) => reached.has(f))) run.push(tests[0][0]);
    result[name] = run.map((f) => f.slice(suite.dir.length + 1));
  }
  return result;
}

/** The tests that read another package's files, in packages that are not suites. There may be none. */
export function unseenReaders({ files, packages }) {
  const dirs = [...packages.values()].map(({ dir }) => dir);
  const suites = Object.values(SUITES).map(({ dir }) => dir);
  return [...files]
    .filter(([f, text]) => {
      const own = dirs.find((dir) => f.startsWith(`${dir}/`));
      if (!own || suites.includes(own) || !TEST.test(f) || !readsRepo(text)) return false;
      const code = text.replace(COMMENT, '$1');
      return dirs.some((dir) => dir !== own && code.includes(`${dir}/`));
    })
    .map(([f]) => f);
}

/** How many test files each suite has. */
export const suiteSizes = ({ files }) =>
  Object.fromEntries(
    Object.entries(SUITES).map(([name, { dir, tests }]) => [
      name,
      [...files.keys()].filter(
        (f) => f.startsWith(`${dir}/`) && tests.test(f.slice(dir.length + 1)),
      ).length,
    ]),
  );

/** The graph of the checkout this is run in. */
export function repoGraph() {
  const paths = execFileSync('git', ['ls-files', '-z', 'packages', 'apps', 'scripts'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\0');
  return buildGraph(
    new Map(
      paths
        .filter((p) => (CODE.test(p) && !p.endsWith('.d.ts')) || p.endsWith('/package.json'))
        .map((p) => [p, readFileSync(p, 'utf8')]),
    ),
  );
}
