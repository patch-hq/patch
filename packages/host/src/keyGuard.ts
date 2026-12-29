// Which tool calls reach the files that hold this host's keys, or change what else it acts on (spec/10 § The
// authority of a turn). Every provider's hook asks here. A path is judged by the file it opens, and refused when
// that cannot be told. A command is read as it is written: a shell can still build a path this cannot see.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { realClaudeConfigDir } from './claudeUserConfig.js';
import { real, splitAtMissing } from './realPlace.js';
import { patchedFiles, toolReach, type Reach } from './toolReach.js';

/** Files directly in the Patch home. A copy or a half-written one (`machine.json.bak`, `host.key.tmp.1`) counts too. */
const KEY_FILES = [
  'host.key',
  'daemon.key',
  'local.key',
  'chat-token.secret',
  'daemon-identity.json',
  'daemon-secrets.env',
  'identity.key',
  'credential.jwt',
  'claude-oauth.json',
  'machine.json',
  'shared-mcp.json',
];
/** Folders of the Patch home that hold a key file per entry, and that file's name. */
const KEYED_FOLDERS = { openai: 'auth.json', turns: 'mcp-servers.json' };
/**
 * The folders of the Patch home any chat may change, besides its agent's own (`KeyGuard.own`). The host acts on
 * what the rest says: its settings, how an update went, another chat's log, its own program.
 */
const OPEN_FOLDER = /^(attachments|threads|logs|meetings|tmp|browser\/downloads)(\/|$)/i;
/** What a person sent: a restricted run only reads it, since a later turn takes what is there for theirs. */
const SENT = /^attachments(\/|$)/i;
/** The programs that change every file they are given, those that change only the last, and those told to by `-i`. */
const CHANGES_ALL = /^(.*\/)?(rm|rmdir|unlink|mv|tee|touch|truncate|mkdir|chmod|chown|shred)$/;
const CHANGES_LAST = /^(.*\/)?(cp|ln|install|rsync|ditto)$/;
const CHANGES_IN_PLACE = /^(.*\/)?(sed|perl)$/;

/** Windows separates names with the character a Unix shell quotes with. */
const slashed = (s: string): string => (process.platform === 'win32' ? s.replace(/\\/g, '/') : s);

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyOf = (names: string[]): string => names.map(escaped).join('|');
const KEY_NAME = new RegExp(
  `(?<![\\w-])(${anyOf([...KEY_FILES, ...Object.values(KEYED_FOLDERS)])})`,
  'i',
);
const KEY_PATH = new RegExp(
  `^((${anyOf(KEY_FILES)})[^/]*|${Object.entries(KEYED_FOLDERS)
    .map(([folder, file]) => `${folder}/(.*/)?${escaped(file)}[^/]*`)
    .join('|')})$`,
  'i',
);
const KEYED_FOLDER = new RegExp(`^(${anyOf(Object.keys(KEYED_FOLDERS))})(/|$)`, 'i');

/** The variable that carries `CodexKeyGuardSettings` to the process Codex runs as its hook. */
export const CODEX_KEY_GUARD_ENV = 'PATCH_KEY_GUARD';
export interface CodexKeyGuardSettings {
  patchHome: string;
  refusal: string;
}

export interface KeyGuard {
  patchHome: string;
  /** The folder a relative path starts from. */
  cwd: string;
  /** Set for a restricted run: the only folders of the Patch home it may name. A `*` is any one name. */
  only?: string[] | undefined;
  /** The folder of the Patch home the chat's agent keeps its own files in. */
  own?: string | undefined;
  /** A command may run in another folder than `cwd` without the call saying so, as Codex's do. */
  cwdUnsure?: boolean;
}

/** The path in an address of a file, a browser's `view-source:` one too, whichever computer it says that is on. */
function inAddress(text: string): string[] {
  const outer = URL.canParse(text) ? new URL(text) : undefined;
  const inner = outer?.protocol === 'view-source:' ? new URL(outer.pathname) : outer;
  return inner?.protocol === 'file:' ? [fileURLToPath(`file://${inner.pathname}`)] : [];
}

/**
 * What tools open for `written`: it as it stands; trimmed and with its accents composed, as Claude Code takes a
 * path; with its `%2F` undone, as Gemini CLI does; and the path in it where it is an address.
 */
function readings(written: string): string[] {
  const trimmed = written.trim().normalize('NFC');
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    // It holds a `%` of its own.
  }
  return [...new Set([written, trimmed, decoded, ...inAddress(trimmed)])];
}

/** Which file or folder this is, whatever name reached it. */
function identity(path: string): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return undefined; // Not there, or not for this user to open.
  }
}

/** Where in `path` a match of `glob` may end that starts at one of `from`. It never goes back, so no pattern is slow. */
function globEnds(glob: string, path: string, from: Set<number>): Set<number> {
  let reached = from;
  for (const part of glob.split(/(\*\*\/?|\*|\?|\[[^\][]*\]|\{[^{}]*\})/)) {
    const next = new Set<number>();
    if (/^\{[^]*\}$/.test(part)) {
      for (const one of part.slice(1, -1).split(',')) {
        for (const end of globEnds(one, path, reached)) next.add(end);
      }
    }
    for (const at of reached) {
      if (part.startsWith('**')) {
        for (let i = at; i <= path.length; i++) next.add(i);
      } else if (part === '*') {
        const end = path.indexOf('/', at);
        for (let i = at; i <= (end === -1 ? path.length : end); i++) next.add(i);
      } else if (part === '?' || /^\[[^]*\]$/.test(part)) {
        // A set is read as any one character: which ones it lists does not matter here.
        if (at < path.length && path[at] !== '/') next.add(at + 1);
      } else if (path.startsWith(part, at)) next.add(at + part.length);
    }
    if (next.size === 0) return next;
    reached = next;
  }
  return reached;
}

/** Where `path` is under `folder`, with `/` between names; undefined when it is outside. '' is the folder. */
function under(folder: string, path: string): string | undefined {
  // Case is ignored: macOS and Windows open `LOCAL.KEY` as `local.key`.
  const rel = relative(folder.toLowerCase(), path.toLowerCase());
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel.split(sep).join('/');
}

class Guard {
  private readonly home: string;
  private readonly only: RegExp[] | undefined;
  /** The home and every folder above it, by what they are. */
  private readonly known = new Map<string, string>();

  /** `shut`: the folder is not a Patch home but one a restricted run may not name at all, itself included. */
  constructor(
    private readonly given: KeyGuard,
    private readonly shut = false,
  ) {
    this.home = real(resolve(given.patchHome));
    for (let dir = this.home; ; dir = dirname(dir)) {
      const id = identity(dir);
      if (id !== undefined) this.known.set(id, dir);
      if (dir === dirname(dir)) break;
    }
    // Only what is inside the Patch home: a chat whose folder holds the home is not given all of it.
    this.only = given.only
      ?.map((p) => under(this.home, this.place(resolve(p))) ?? '')
      .filter((rel) => rel !== '')
      .map((rel) => new RegExp(`^${rel.split('*').map(escaped).join('[^/]+')}(/|$)`));
  }

  /** A `~`, `$HOME` or `$PATCH_HOME` written out, as the shell does. */
  private expand(text: string): string {
    return text
      .replace(/\$(PATCH_HOME\b|\{PATCH_HOME\})/g, () => this.given.patchHome)
      .replace(/\$(HOME\b|\{HOME\})/g, () => homedir())
      .replace(/(^|[\s=:"'(<>])~(?=[/\s"')]|$)/g, (_all, before: string) => before + homedir());
  }

  /**
   * `path` by the names the home and the folders above it have here. One folder can have several that are each
   * real: macOS has every one again under `/System/Volumes/Data`, and a mount may give any another.
   */
  private byKnownName(path: string): string {
    const [there, rest] = splitAtMissing(path);
    for (let dir = there; ; dir = dirname(dir)) {
      const known = this.known.get(identity(dir) ?? '');
      if (known !== undefined) return join(known, there.slice(dir.length), rest);
      if (dir === dirname(dir)) return path;
    }
  }

  /** Where an absolute path really leads. */
  private place(path: string): string {
    return this.byKnownName(real(path));
  }

  /** Every path a tool may take `written` for. */
  private targets(written: string): string[] {
    if (written.includes('\0')) throw new Error('a path cannot hold a NUL');
    return readings(written).map((reading) => this.expand(reading));
  }

  /**
   * Every place `written` may open from `base`. A `..` after a link is the folder above where the link leads, to
   * the disk; to a shell's `cd`, or a tool that tidies a path first, it only undoes the link's name.
   */
  private places(base: string, written: string): string[] {
    return this.targets(written).flatMap((target) => {
      const tidied = this.place(resolve(base, target));
      const names = target.split(sep === '/' ? '/' : /[\\/]/).filter((n) => n !== '' && n !== '.');
      if (!names.includes('..')) return [tidied];
      let at = isAbsolute(target) ? parse(target).root : this.place(base);
      for (const [i, name] of names.entries()) {
        at = name === '..' ? dirname(at) : this.place(join(at, name));
        if (existsSync(at)) continue;
        // The disk goes no further than a name that is not there.
        const rest = names.slice(i + 1);
        return rest.includes('..') ? [tidied] : [tidied, [at, ...rest].join(sep)];
      }
      return [tidied, at];
    });
  }

  /** Whether naming `path` is refused: a key file, or for a restricted run any of the Patch home it is not given. */
  path(path: string, base = this.given.cwd): boolean {
    // A link in there may lead out of it, as a skill kept elsewhere does.
    if (this.shut) {
      const named = this.targets(path).map((target) => this.byKnownName(resolve(base, target)));
      if (named.some((at) => under(this.home, at) && this.closed(at))) return true;
    }
    return this.places(base, path).some((at) => {
      const rel = under(this.home, at);
      if (rel === undefined) return false;
      return KEY_PATH.test(rel) || ((rel !== '' || this.shut) && this.closed(at));
    });
  }

  /** Whether changing `path` changes what the host acts on. What a wildcard matches is in the folder before it. */
  change(path: string, base = this.given.cwd): boolean {
    if (this.shut) return false; // Refused by its name already.
    const { own } = this.given;
    return this.places(base, path.replace(/[^/]*[*?[][^]*$/, '.')).some((at) => {
      const rel = under(this.home, at);
      if (rel === undefined) return false;
      if (OPEN_FOLDER.test(rel)) return this.only !== undefined && SENT.test(rel);
      return own === undefined || under(this.place(resolve(own)), at) === undefined;
    });
  }

  /** The files one command of a pipeline writes over, moves or removes. */
  private changedBy(words: string[], segment: string): string[] {
    const after = (program: RegExp): string[] => {
      const at = words.findIndex((w) => program.test(w));
      return at === -1 ? [] : words.slice(at + 1).filter((w) => !w.startsWith('-'));
    };
    return [
      ...[...segment.matchAll(/>\|?\s*([^\s<>]+)/g)].map((m) => m[1]!),
      ...after(CHANGES_ALL),
      ...after(CHANGES_LAST).slice(-1),
      ...(words.some((w) => /^(-[a-z]*i|--in-place)/i.test(w)) ? after(CHANGES_IN_PLACE) : []),
      ...after(/^of$/).slice(0, 1),
    ];
  }

  private closed(at: string): boolean {
    const rel = under(this.home, at) ?? '';
    return this.only !== undefined && !this.only.some((folder) => folder.test(rel));
  }

  /** Whether reading everything under `path` reads a key file. `above`: also when the Patch home is somewhere below it. */
  folder(path: string, base = this.given.cwd, above = true): boolean {
    return this.places(base, path).some((at) => {
      const rel = under(this.home, at);
      if (rel === undefined) return above && under(at, this.home) !== undefined;
      return rel === '' || KEYED_FOLDER.test(rel) || this.closed(at);
    });
  }

  /** The key files there are, for a wildcard to be held against. */
  private keyFiles(): string[] {
    const names = (dir: string): string[] =>
      statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(dir) : [];
    if (this.shut) return ['', ...names(this.home)].map((name) => join(this.home, name));
    return [
      ...names(this.home).filter((name) => KEY_PATH.test(name)),
      ...Object.entries(KEYED_FOLDERS).flatMap(([folder, file]) =>
        names(join(this.home, folder)).map((entry) => `${folder}/${entry}/${file}`),
      ),
    ].map((rel) => join(this.home, rel));
  }

  /** Whether a wildcard matches a key file, or starts from a folder that is refused. */
  private wildcard(written: string, base: string): boolean {
    const word = this.expand(written.trim());
    // A `..` after a wildcard undoes it, whatever it matched.
    return [...new Set([word, normalize(word)])].some((glob) => {
      const plain = /^[^*?[{]*/.exec(glob)![0];
      const fixed = plain.slice(0, plain.lastIndexOf('/') + 1);
      const pattern = glob.slice(fixed.length).toLowerCase();
      const dirs = this.places(base, fixed);
      const hits = this.keyFiles().some((file) =>
        dirs.some((dir) => {
          const rel = under(dir, file);
          return rel !== undefined && globEnds(pattern, rel, new Set([0])).has(rel.length);
        }),
      );
      return hits || this.path(fixed, base);
    });
  }

  glob(pattern: string, base: string): boolean {
    return this.places(this.given.cwd, base).some((from) => this.wildcard(pattern, from));
  }

  /** Whether text a tool may take for a path, or for a pattern of them, names what is refused. */
  named(text: string): boolean {
    return this.path(text) || (/[*?[{]/.test(text) && this.wildcard(text, this.given.cwd));
  }

  /** Whether a shell command names a key file: outright, by a wildcard, from inside its folder, or by reading the whole folder. */
  command(command: string): boolean {
    const joined = this.expand(command.replace(/\\\r?\n/g, ''));
    const text = slashed(joined).replace(/["'\\]/g, '');
    const homes = [this.given.patchHome, this.home].map((h) => escaped(slashed(h))).join('|');
    // `.patch` as a name of its own, for a script that joins the home folder on itself.
    // Not `.claude`: every project may have one.
    const name =
      !this.shut && basename(this.home).startsWith('.') ? escaped(basename(this.home)) : undefined;
    /** What follows each mention of the Patch home, however it is written. */
    const after = (spelt: string): string[] =>
      [...text.matchAll(new RegExp(`(?:${spelt})(?![\\w.-])([^\\s;|&()<>\`,]*)`, 'gi'))].map(
        (m) => m[1]!,
      );
    const mentioned = after(name === undefined ? homes : `${homes}|(?<![\\w.-])${name}`).length > 0;
    const inHome = under(this.home, this.place(resolve(this.given.cwd))) === '';
    if ((mentioned || inHome) && KEY_NAME.test(text)) return true;
    // `/other/.patch` is another folder's, and is judged below as the path it is.
    const own = name === undefined ? homes : `${homes}|(?<![\\w.-]/?)${name}`;
    const inside = after(own).filter((rest) => rest.startsWith('/'));
    if (inside.some((r) => this.closed(join(this.home, r)) || this.path(`.${r}`, this.home))) {
      return true;
    }
    // Codex runs an `apply_patch` written as a command itself.
    if (patchedFiles(command).some((file) => this.change(file))) return true;
    let base = this.given.cwd;
    // `{a,b}` is read as a wildcard, so its commas do not split the word.
    for (const segment of text.replace(/\{[^{}\s]*\}/g, '*').split(/[;|&\n()`]+/)) {
      const words = segment.split(/[\s<>=,]+/).filter((w) => w !== '');
      for (const word of new Set(words)) {
        if (/[*?[]/.test(word) ? this.wildcard(word, base) : this.path(word, base)) return true;
        if (this.given.cwdUnsure && KEY_PATH.test(word) && !existsSync(resolve(base, word))) {
          return true;
        }
      }
      if (this.readsFolder(words, segment, text, base)) return true;
      if (this.changedBy(words, segment).some((w) => this.change(w, base))) return true;
      const cd = words.findIndex((w) => w === 'cd' || w === 'pushd');
      if (cd !== -1 && words[cd + 1] !== undefined) base = resolve(base, words[cd + 1]!);
    }
    return false;
  }

  /** Whether one command of a pipeline copies or searches a folder that holds the key files. */
  private readsFolder(words: string[], segment: string, whole: string, base: string): boolean {
    const at = words.findIndex((w) =>
      /^(.*\/)?([efz]?grep|rg|ag|ack|tar|zip|7z|cpio|pax|cp|mv|rsync|scp|ditto|ln|find)$/.test(w),
    );
    if (at === -1) return false;
    const tool = basename(words[at]!);
    const flags = (re: RegExp): boolean => words.slice(at + 1).some((w) => re.test(w));
    let named = words.slice(at + 1).filter((w) => !w.startsWith('-'));
    let above = true;
    if (/^([efz]?grep|rg|ag|ack)$/.test(tool)) {
      if (!flags(/^(-[a-z]*[ef]|--regexp.*|--file.*)$/)) named = named.slice(1); // The first is the pattern.
      if (named.length === 0) named = ['.'];
    }
    if (/grep$/.test(tool)) {
      if (!flags(/^(-[a-z]*r[a-z]*|--(dereference-)?recursive)$/i)) return false;
    } else if (/^(rg|ag|ack)$/.test(tool)) {
      above = flags(/^(-[a-z]*(\.|uu)[a-z]*|--hidden)$/);
    } else if (tool === 'tar') {
      if (!/^-?[a-z]*[cru][a-z]*$/.test(words[at + 1] ?? '') && !flags(/^--(create|append)$/)) {
        return false;
      }
    } else if (tool === 'find') {
      if (!/-exec|-ok|\bxargs\b|\bread\b|\bfor\b/.test(whole)) return false;
      above = false;
    } else if (/^(cp|mv|rsync|scp|ditto|ln)$/.test(tool)) {
      named = named.slice(0, -1); // The last is where it goes.
    }
    return named.some((w) => !/[*?[]/.test(w) && this.folder(w, base, above));
  }
}

/** Whether what a tool call does reaches the host's key files, or changes another file the host acts on. */
export function reaches(what: Reach, given: KeyGuard): boolean {
  // The CLI's sign-in is where a person's terminal keeps it, which need not be the host's own folder.
  const cli = [join(homedir(), '.patch'), process.env['PATCH_CONFIG_DIR'] ?? ''];
  const homes = new Set([given.patchHome, ...cli].filter((h) => h !== '').map((h) => resolve(h)));
  // Every later session loads the user's own Claude config, so a restricted run is given a copy instead.
  const shut =
    given.only === undefined ? [] : [realClaudeConfigDir(), join(homedir(), '.claude.json')];
  const { opens = [], changes = [], searches = [], globs = [], commands = [] } = what;
  const refused = (guard: Guard): boolean =>
    commands.some((c) => guard.command(c)) ||
    [...opens, ...changes].some((p) => guard.named(p)) ||
    changes.some((p) => guard.change(p)) ||
    searches.some((p) => guard.path(p) || guard.folder(p)) ||
    globs.some(({ pattern, from }) => guard.glob(pattern, from));
  try {
    return (
      [...homes].some((home) => refused(new Guard({ ...given, patchHome: home }))) ||
      shut.some((folder) => refused(new Guard({ ...given, patchHome: folder }, true)))
    );
  } catch {
    return true; // What it opens cannot be told, so it may be one of them.
  }
}

/** `reaches`, for a call of a tool whose name is its provider's own. */
export const reachesHostKeys = (tool: string, input: unknown, given: KeyGuard): boolean =>
  reaches(toolReach(tool, input), given);
