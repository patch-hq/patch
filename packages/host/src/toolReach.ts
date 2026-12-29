// What a tool call opens, changes, searches and runs, as the provider that runs the tool has it. The key guard
// (`keyGuard.ts`) judges that and never sees the tool's name, which some agents word themselves.

export interface Reach {
  /** Text the tool may open as a path. */
  opens?: string[];
  /** Text it may open as a path and change. */
  changes?: string[];
  /** Folders it reads everything under. */
  searches?: string[];
  /** Patterns it lists files by, and the folder each starts from. */
  globs?: { pattern: string; from: string }[];
  commands?: string[];
}

/** The tools that change the file they name; `mcp__files__write_file` is one. */
const CHANGING_TOOL =
  /^(.*__)?[a-z_]*(write|edit|replace|create|delete|remove|move|rename|mkdir|save)/i;
/** What Claude Code's own tools are given that is the text of a file, a change or a to-do, and never a path. */
const TEXT_ARGUMENTS = new Set(['content', 'old_string', 'new_string', 'new_source']);
const COMMAND_ARGUMENT = /^(command|cmd|script)$/i;

/** The files a patch in Codex's format changes, its header lines read as leniently as Codex reads them. */
export const patchedFiles = (patch: string): string[] =>
  [...patch.matchAll(/^[^\S\n]*\*\*\* (?:(?:Add|Update|Delete) File|Move to):([^\n]+)$/gm)].map(
    (m) => m[1]!.trim(),
  );

/**
 * Everything in a tool's input: what it gives as a command is one, and every other piece of text is a path the
 * tool might open, the names of its fields included where they are written as one. `text` names the fields that
 * are neither.
 */
export function reachOf(
  input: unknown,
  changes: boolean,
  text: ReadonlySet<string> = new Set(),
): Reach {
  const commands: string[] = [];
  const paths: string[] = [];
  const read = (value: unknown, key: string): void => {
    const isCommand = COMMAND_ARGUMENT.test(key);
    if (typeof value === 'string') {
      if (value !== '') (isCommand ? commands : paths).push(value);
    } else if (Array.isArray(value)) {
      if (isCommand && value.every((v) => typeof v === 'string')) commands.push(value.join(' '));
      else for (const v of value) read(v, key);
    } else if (typeof value === 'object' && value !== null) {
      for (const [k, v] of Object.entries(value)) {
        if (text.has(k)) continue;
        if (/[\\/]/.test(k)) paths.push(k);
        read(v, k);
      }
    }
  };
  read(input, '');
  return { commands, [changes ? 'changes' : 'opens']: paths };
}

/** A call of a tool whose name is its provider's own, as Claude Code's and Codex's are. */
export function toolReach(tool: string, input: unknown): Reach {
  const given = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  if (tool === 'apply_patch') {
    // The text of the change is not a command. What names no file is read as any other call.
    const changes = patchedFiles(String(given['command'] ?? given['input'] ?? ''));
    if (changes.length > 0) return { changes };
  }
  if (tool === 'Grep' || tool === 'Glob') {
    const { path, pattern } = given;
    const from = typeof path === 'string' ? path : '.';
    if (tool === 'Grep') return { searches: [from] };
    return { opens: [from], globs: typeof pattern === 'string' ? [{ pattern, from }] : [] };
  }
  return reachOf(
    input,
    CHANGING_TOOL.test(tool),
    tool.startsWith('mcp__') ? undefined : TEXT_ARGUMENTS,
  );
}
