// The command line and environment text an MCP server's editor shows, and the wire's verdict on a list.

import { McpServerList, type McpServerConfig } from '@patch/wire';

/**
 * `npx -y @playwright/mcp --headless` → command + args. Quotes group words and
 * may sit inside one (`--root="/my dir"`); inside double quotes `\"` and `\\`
 * are escapes, inside single quotes nothing is.
 */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      const next = line[i + 1];
      if (c === '\\' && (next === '"' || next === '\\')) {
        word += next;
        i++;
      } else if (c === '"') quote = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push(word);
      word = '';
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (started) out.push(word);
  return out;
}

/** The reverse, quoting any word that is empty or holds a space or a quote. */
export function joinCommandLine(words: string[]): string {
  return words
    .map((w) =>
      /[\s"']/.test(w) || w === '' ? `"${w.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : w,
    )
    .join(' ');
}

/** `KEY=VALUE` lines → env. A line with no `=` is an error, named. */
export function parseEnvLines(text: string): { env: Record<string, string> } | { error: string } {
  const env: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) return { error: `Environment line "${line}" is not KEY=VALUE` };
    env[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return { env };
}

export function envToLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

/** The first thing the wire's schema says is wrong with a list, or null. */
export function mcpListProblem(list: McpServerConfig[]): string | null {
  const parsed = McpServerList.safeParse(list);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (!issue) return 'Invalid MCP server list';
  const field = issue.path.filter((p) => typeof p === 'string').join('.');
  if (field === 'name' && issue.code === 'invalid_string') {
    return 'Name may only use letters, digits, - and _ (at most 64)';
  }
  if (field === 'command') return 'Command is required';
  if (field === 'url') return 'URL must be a full address, like http://home.local:8123/api/mcp';
  return issue.message;
}

/** Where a server is reached: its command line, or its address. */
export function serverTarget(s: McpServerConfig): string {
  return 'url' in s ? s.url : joinCommandLine([s.command, ...s.args]);
}
