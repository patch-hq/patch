// Which tool calls reach the files that hold this host's keys, or change what else it acts on (spec/10 § The
// authority of a turn). Every provider's hook asks here. It reads a call as it is written: a shell can still build a path this cannot see.

import { existsSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realClaudeConfigDir } from './claudeUserConfig.js';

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
/** The tools that change the file they name; `mcp__files__write_file` is one. */
const CHANGING_TOOL =
  /^(.*__)?[a-z_]*(write|edit|replace|create|delete|remove|move|rename|mkdir|save)/i;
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

/** The most links in a row an operating system follows. */
const MAX_LINKS = 40;

function linkAt(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined; // Not a link.
  }
}

/** `path` through every symlink, as far as it exists, one to a file not made yet included; case is the disk's own. */
export function real(path: string, links = MAX_LINKS): string {
  if (existsSync(path)) return realpathSync.native(path);
  if (dirname(path) === path) return path;
  const parent = real(dirname(path), links);
  const link = links > 0 ? linkAt(path) : undefined;
  return link === undefined ? join(parent, basename(path)) : real(resolve(parent, link), links - 1);
}

/**
 * Every place `path` may open from `base`. A `..` after a link is the folder above where the link leads, to
 * the disk; to a shell's `cd`, or a tool that tidies a path first, it only undoes the link's name.
 */
function places(base: string, path: string): string[] {
  const tidied = real(resolve(base, path));
  const names = path.split(sep === '/' ? '/' : /[\\/]/);
  if (!names.includes('..')) return [tidied];
  const from = isAbsolute(path) ? parse(path).root : real(base);
  const followed = names
    .filter((name) => name !== '' && name !== '.')
    .reduce((at, name) => (name === '..' ? dirname(at) : real(resolve(at, name))), from);
  return [tidied, followed];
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

  /** `shut`: the folder is not a Patch home but one a restricted run may not name at all, itself included. */
  constructor(
    readonly given: KeyGuard,
    private readonly shut = false,
  ) {
    this.home = real(resolve(given.patchHome));
    // Only what is inside the Patch home: a chat whose folder holds the home is not given all of it.
    this.only = given.only
      ?.map((p) => under(this.home, real(resolve(p))) ?? '')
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

  /** Whether naming `path` is refused: a key file, or for a restricted run any of the Patch home it is not given. */
  path(path: string, base = this.given.cwd): boolean {
    let target = this.expand(path);
    if (/^file:\/\//i.test(target)) {
      try {
        target = fileURLToPath(target);
      } catch {
        return false; // An address of another machine, which no tool opens as a file here.
      }
    }
    const named = resolve(base, target);
    // A link in there may lead out of it, as a skill kept elsewhere does.
    if (this.shut && under(resolve(this.given.patchHome), named) && this.closed(named)) return true;
    return places(base, target).some((at) => {
      const rel = under(this.home, at);
      if (rel === undefined) return false;
      return KEY_PATH.test(rel) || ((rel !== '' || this.shut) && this.closed(at));
    });
  }

  /** Whether changing `path` changes what the host acts on. */
  change(path: string, base = this.given.cwd): boolean {
    if (this.shut) return false; // Refused by its name already.
    const { own } = this.given;
    return places(base, this.expand(path)).some((at) => {
      const rel = under(this.home, at);
      if (rel === undefined || OPEN_FOLDER.test(rel)) return false;
      return own === undefined || under(real(resolve(own)), at) === undefined;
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
    ].map((w) => w.replace(/[^/]*[*?[].*$/, '.')); // What a wildcard matches is in the folder before it.
  }

  private closed(at: string): boolean {
    const rel = under(this.home, at) ?? '';
    return this.only !== undefined && !this.only.some((folder) => folder.test(rel));
  }

  /** Whether reading everything under `path` reads a key file. `above`: also when the Patch home is somewhere below it. */
  folder(path: string, base = this.given.cwd, above = true): boolean {
    return places(base, this.expand(path)).some((at) => {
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

  private wildcard(word: string, base: string): boolean {
    const plain = /^[^*?[]*/.exec(word)![0];
    const fixed = plain.slice(0, plain.lastIndexOf('/') + 1);
    const dirs = places(base, fixed);
    const rest = word
      .slice(fixed.length)
      .split(/(\*\*|\*|\?|\[[^\]]*\])/)
      .map((part) => {
        if (part === '**') return '.*';
        if (part === '*') return '[^/]*';
        // A set is read as any one character: which ones it lists does not matter here.
        return part === '?' || /^\[.*\]$/.test(part) ? '[^/]' : escaped(part);
      })
      .join('');
    const pattern = new RegExp(`^${rest}$`, 'i');
    const hits = this.keyFiles().some((file) =>
      dirs.some((dir) => {
        const rel = under(dir, file);
        return rel !== undefined && pattern.test(rel);
      }),
    );
    return hits || this.path(fixed, base);
  }

  glob(pattern: string, base: string): boolean {
    return places(this.given.cwd, this.expand(base)).some((from) =>
      this.wildcard(this.expand(pattern), from),
    );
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
    const inHome = under(this.home, real(resolve(this.given.cwd))) === '';
    if ((mentioned || inHome) && KEY_NAME.test(text)) return true;
    // `/other/.patch` is another folder's, and is judged below as the path it is.
    const own = name === undefined ? homes : `${homes}|(?<![\\w.-]/?)${name}`;
    const inside = after(own).filter((rest) => rest.startsWith('/'));
    if (inside.some((r) => this.closed(join(this.home, r)) || this.path(`.${r}`, this.home))) {
      return true;
    }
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

type Input = Record<string, unknown>;

/** The files a Codex `apply_patch` call changes; the text of the change is not a command. */
const patchedFiles = (patch: string): string[] =>
  [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) =>
    m[1]!.trim(),
  );

/**
 * Whether a tool call reaches the host's key files, or changes another file the host acts on. Any tool of any server is read the same way: what it
 * gives as a command is read as one, and every other piece of text as a path it might open.
 */
export function reachesHostKeys(tool: string, input: unknown, given: KeyGuard): boolean {
  // The CLI's sign-in is where a person's terminal keeps it, which need not be the host's own folder.
  const cli = [join(homedir(), '.patch'), process.env['PATCH_CONFIG_DIR'] ?? ''];
  const homes = new Set([given.patchHome, ...cli].filter((h) => h !== '').map((h) => resolve(h)));
  // Every later session loads the user's own Claude config, so a restricted run is given a copy instead.
  const shut =
    given.only === undefined ? [] : [realClaudeConfigDir(), join(homedir(), '.claude.json')];
  return (
    [...homes].some((home) => reaches(tool, input, new Guard({ ...given, patchHome: home }))) ||
    shut.some((folder) => reaches(tool, input, new Guard({ ...given, patchHome: folder }, true)))
  );
}

function reaches(tool: string, input: unknown, guard: Guard): boolean {
  const { given } = guard;
  const top = (typeof input === 'object' && input !== null ? input : {}) as Input;
  if (tool === 'apply_patch') {
    return patchedFiles(String(top['command'] ?? top['input'] ?? '')).some(
      (f) => guard.path(f) || guard.change(f),
    );
  }
  if (tool === 'Grep' || tool === 'Glob') {
    const root = typeof top['path'] === 'string' ? top['path'] : given.cwd;
    if (guard.path(root)) return true;
    return tool === 'Grep'
      ? guard.folder(root)
      : typeof top['pattern'] === 'string' && guard.glob(top['pattern'], root);
  }
  const changes = CHANGING_TOOL.test(tool);
  const reachedBy = (value: unknown, key: string): boolean => {
    const isCommand = /^(command|cmd|script)$/i.test(key);
    if (Array.isArray(value)) {
      if (isCommand && value.every((v) => typeof v === 'string')) {
        return guard.command(value.join(' '));
      }
      return value.some((v) => reachedBy(v, key));
    }
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).some(([k, v]) => reachedBy(v, k));
    }
    if (typeof value !== 'string' || value === '') return false;
    if (isCommand) return guard.command(value);
    if (value.length > 4096 || /[\n\0]/.test(value)) return false;
    return guard.path(value) || (changes && guard.change(value));
  };
  return reachedBy(top, '');
}
