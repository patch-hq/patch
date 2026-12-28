// The places a search looks, in the order it looks (spec/02 § Searching). A root is split into
// UNITS: project folders, the repositories nested in them, and what is left of the root. Each
// unit is listed on its own, so a limit cuts caches and never a project, and a repository an
// outer .gitignore ignores is still found.

import { stat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { RG_COMMON_ARGS, rgLines } from './rg.js';

/** Units past this many are dropped, least recently used first, and the search says it is truncated. */
export const MAX_UNITS = 300;
/** How deep below a place that is worked in repositories are looked for. */
const DISCOVERY_DEPTH = 3;
/** Folders in a macOS home whose first read raises a permission prompt. */
const MAC_PROTECTED = ['Library', 'Pictures', 'Music', 'Movies', '.Trash'];

export interface Unit {
  /** Absolute, symlinks resolved. */
  dir: string;
  /** What its paths are prefixed with: relative to the search root, empty for the root itself, or absolute for a project outside it. */
  rel: string;
  /** A git repository: listed by its own ignore rules, not those of a repository around it. */
  repo: boolean;
  /** Units directly below this one, relative to it; they are listed in their own turn. */
  excludes: string[];
}

export interface Plan {
  units: Unit[];
  /** Units were dropped for the limit, so files an outer ignore file hides may be missing. */
  capped: boolean;
}

/**
 * The units in the order they are looked at, in stages that each resolve as soon as they can be
 * known: the most recent project folder with the repositories in it, then the other project folders
 * with theirs, then the rest of the root. A stage can be listed while the later ones are still being
 * found. A repository root has nothing before its own stage.
 */
export type StagedPlan = readonly Promise<Plan>[];

export interface Where {
  /** The user's home, for the macOS protected folders; defaults to this host's. */
  home?: string;
  platform?: NodeJS.Platform;
}

const within = (parent: string, path: string): boolean => {
  const rel = relative(parent, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Characters rg's glob syntax would read as pattern. */
const globLiteral = (path: string): string => path.replace(/[\\*?[\]{}!]/g, '\\$&');

/** Globs leaving out the protected folders of `home` that sit under `dir`, unless `dir` is inside one. */
export function protectedGlobs(dir: string, home: string, platform: NodeJS.Platform): string[] {
  if (platform !== 'darwin') return [];
  return MAC_PROTECTED.flatMap((name) => {
    const path = join(home, name);
    return within(dir, path) ? ['--glob', `!/${globLiteral(relative(dir, path))}`] : [];
  });
}

/** rg's arguments for looking at one unit: its own ignore rules, the units below it left out. */
export function unitArgs(unit: Unit, where: Where = {}): string[] {
  const { home = homedir(), platform = process.platform } = where;
  return [
    ...RG_COMMON_ARGS,
    ...(unit.repo ? ['--no-ignore-parent'] : []),
    ...unit.excludes.flatMap((rel) => ['--glob', `!/${globLiteral(rel)}`]),
    ...protectedGlobs(unit.dir, home, platform),
  ];
}

/**
 * Every repository under each scope, found as `.git/HEAD` within DISCOVERY_DEPTH. It does not go
 * into package-manager checkouts or hidden folders, so a cache is never taken for a project.
 */
async function discover(scopes: string[], where: Where, signal: AbortSignal): Promise<string[]> {
  const { home = homedir(), platform = process.platform } = where;
  const found = new Set<string>();
  await Promise.all(
    scopes.map((scope) =>
      rgLines(
        [
          '--files',
          '--hidden',
          '--no-ignore',
          '--no-messages',
          '--max-depth',
          String(DISCOVERY_DEPTH + 2),
          // Later globs win: hidden folders and node_modules are out, except `.git` itself.
          '--glob',
          '!node_modules',
          '--glob',
          '!.*',
          '--glob',
          '.git',
          '--glob',
          '**/.git/HEAD',
          ...protectedGlobs(scope, home, platform),
        ],
        scope,
        (lines) => {
          // A linked worktree or submodule has a `.git` file, not a folder; its files are its parent's to list.
          for (const line of lines) {
            if (line.endsWith('/.git/HEAD')) found.add(join(scope, dirname(dirname(line))));
          }
        },
        signal,
      ),
    ),
  );
  return [...found].sort();
}

/** Every stage as one plan. */
export async function settle(plan: StagedPlan): Promise<Plan> {
  const stages = await Promise.all(plan);
  return { units: stages.flatMap((s) => s.units), capped: stages.some((s) => s.capped) };
}

/** The units directly below each of `units`, among `among`, are what it leaves for them. */
function leaveOut(units: Unit[], among: readonly string[]): void {
  for (const unit of units) {
    const inside = among.filter((d) => within(unit.dir, d));
    unit.excludes = inside
      .filter((d) => !inside.some((w) => w !== d && within(w, d)))
      .map((d) => relative(unit.dir, d));
  }
}

/**
 * `units` in looking order: as listed, except that a unit that is not a repository and holds others
 * comes after them, since a home that is a project would otherwise fill the limit with its caches.
 */
function order(units: Unit[]): Unit[] {
  const key = new Map(units.map((u, i) => [u, i]));
  for (const unit of [...units].sort((a, b) => b.dir.length - a.dir.length)) {
    const inner = units.filter((v) => v !== unit && within(unit.dir, v.dir));
    if (!unit.repo && inner.length > 0) {
      key.set(unit, Math.max(key.get(unit)!, ...inner.map((v) => key.get(v)!)) + 0.5);
    }
  }
  return [...units].sort((a, b) => key.get(a)! - key.get(b)!);
}

/**
 * The units of `root`. `projects` are the host's project folders, most recently used first; those
 * outside the root are units too when `outside` is set, and their paths are absolute. Projects are
 * looked at first, then the repositories found in them, then repositories found elsewhere in the
 * root, then the rest of the root — except that a repository root comes first.
 */
export function planUnits(
  root: string,
  projects: readonly string[],
  signal: AbortSignal,
  where: Where = {},
  outside = false,
): StagedPlan {
  const base = (async () => {
    const real = await realpath(root);
    const resolved = await Promise.all(projects.map((p) => realpath(p).catch(() => null)));
    const known = [...new Set(resolved.filter((p): p is string => p !== null))];
    const mine = known.filter(
      (p) => within(real, p) || (outside && p !== real && !within(p, real)),
    );
    const rootRepo = await exists(join(real, '.git'));
    const searched = rootRepo || known.some((p) => p === real || within(p, real));
    return { real, mine, searched, rootRepo };
  })();
  const make = (real: string, dirs: string[]): Promise<Unit[]> =>
    Promise.all(
      dirs.map(
        async (dir): Promise<Unit> => ({
          dir,
          rel: dir === real ? '' : within(real, dir) ? relative(real, dir) : dir,
          repo: await exists(join(dir, '.git')),
          excludes: [],
        }),
      ),
    );
  /** `wanted` as units, apart from those `claimed` by an earlier stage, within the room left under the limit. */
  const stage = async (
    real: string,
    wanted: string[],
    claimed: ReadonlySet<string>,
  ): Promise<Plan> => {
    const room = Math.max(0, MAX_UNITS - claimed.size);
    const dirs = [...new Set(wanted)].filter((d) => d !== real && !claimed.has(d));
    const units = await make(real, dirs.slice(0, room));
    leaveOut(units, [...claimed, ...units.map((u) => u.dir)]);
    return { units: order(units), capped: dirs.length > room };
  };
  const none: Plan = { units: [], capped: false };
  const taken = (...plans: Plan[]): Set<string> =>
    new Set(plans.flatMap((p) => p.units.map((u) => u.dir)));

  const rootFound = base.then(({ real, mine, searched, rootRepo }) =>
    searched ? discover(rootRepo ? [real, ...mine] : [real], where, signal) : [],
  );
  // The most recent project, when no other project is inside it, depends on nothing but its own contents.
  const lead = base.then(async ({ real, mine, rootRepo }) => {
    const [first] = mine;
    if (rootRepo || first === undefined || mine.some((p) => p !== first && within(first, p))) {
      return none;
    }
    return stage(real, [first, ...(await discover([first], where, signal))], new Set());
  });
  const projectsAfter = Promise.all([base, lead]).then(async ([{ real, mine, rootRepo }, head]) => {
    if (rootRepo) return none;
    const claimed = taken(head);
    const rest = mine.filter((p) => !claimed.has(p));
    return stage(real, [...rest, ...(await discover(rest, where, signal))], claimed);
  });
  const later = Promise.all([base, lead, projectsAfter, rootFound]).then(
    async ([{ real, mine, rootRepo }, head, rest, found]) => {
      const claimed = taken(head, rest);
      const plan = await stage(real, [...(rootRepo ? mine : []), ...found], claimed);
      const top = (await make(real, [real]))[0]!;
      leaveOut([top], [...claimed, ...plan.units.map((u) => u.dir)]);
      return {
        units: order(rootRepo ? [top, ...plan.units] : [...plan.units, top]),
        capped: plan.capped,
      };
    },
  );
  // A caller that fails on an earlier stage never reads `later`, which would then report the same failure unheard.
  later.catch(() => {});
  return [lead, projectsAfter, later];
}
