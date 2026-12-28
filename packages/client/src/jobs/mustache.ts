// The server's prompt templates are mustache, rendered with escaping off
// (packages/server/src/jobs/fire-prompt.ts). The phone cannot import the
// server's library, so this is the same grammar in the part a prompt uses:
// `{{x}}`, `{{{x}}}`, `{{&x}}`, `{{#x}}`, `{{^x}}`, `{{/x}}`, `{{! note }}`,
// `{{> partial}}` (always empty: the server passes none) and `{{=<% %>=}}`,
// with mustache.js's lookup rules and its "a line holding only section tags
// vanishes" rule. test/jobs/mustache.test.ts renders a corpus through both
// and compares.

export type MustacheToken =
  | { type: 'text'; value: string }
  | { type: 'name' | '&' | '{'; value: string; start: number; end: number }
  | { type: '#' | '^'; value: string; start: number; end: number; children: MustacheToken[] }
  | { type: '>' | '!'; value: string; start: number; end: number };

/** A template this grammar cannot read: an unclosed section, a stray close. */
export class TemplateError extends Error {
  constructor(
    message: string,
    readonly at: number,
  ) {
    super(`${message} at ${at}`);
  }
}

type Raw =
  | { kind: 'char'; ch: string }
  | { kind: 'tag'; type: string; value: string; start: number; end: number };

/** Split a template into tokens, nesting sections. Throws `TemplateError` like the server's library. */
export function parseTemplate(template: string): MustacheToken[] {
  let open = '{{';
  let close = '}}';
  const raw: Array<Raw | null> = [];
  let spaces: number[] = [];
  let hasTag = false;
  let nonSpace = false;

  const stripLine = (): void => {
    if (hasTag && !nonSpace) for (const k of spaces) raw[k] = null;
    spaces = [];
    hasTag = false;
    nonSpace = false;
  };
  const text = (from: number, to: number): void => {
    for (let i = from; i < to; i += 1) {
      const ch = template.charAt(i);
      if (/\s/.test(ch)) spaces.push(raw.length);
      else nonSpace = true;
      raw.push({ kind: 'char', ch });
      if (ch === '\n') stripLine();
    }
  };

  let pos = 0;
  const len = template.length;
  while (pos < len) {
    const openAt = template.indexOf(open, pos);
    if (openAt === -1) {
      text(pos, len);
      break;
    }
    text(pos, openAt);
    let p = openAt + open.length;
    let type = 'name';
    const c = template.charAt(p);
    if (c !== '' && '#^/&{>=!'.includes(c)) {
      type = c;
      p += 1;
    }
    let value: string;
    let end: number;
    if (type === '=') {
      const eq = template.indexOf('=' + close, p);
      if (eq === -1) throw new TemplateError('Unclosed tag', openAt);
      value = template.slice(p, eq);
      end = eq + 1 + close.length;
    } else if (type === '{') {
      const brace = template.indexOf('}' + close, p);
      if (brace === -1) throw new TemplateError('Unclosed tag', openAt);
      value = template.slice(p, brace);
      end = brace + 1 + close.length;
    } else {
      const at = template.indexOf(close, p);
      if (at === -1) throw new TemplateError('Unclosed tag', openAt);
      value = template.slice(p, at);
      end = at + close.length;
    }
    value = value.trim();
    hasTag = true;
    if (type === '=') {
      const parts = value.split(/\s+/);
      if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
        throw new TemplateError(`Invalid tags: ${value}`, openAt);
      }
      open = parts[0] as string;
      close = parts[1] as string;
    } else {
      raw.push({ kind: 'tag', type, value, start: openAt, end });
      if (type === 'name' || type === '{' || type === '&') nonSpace = true;
    }
    pos = end;
  }
  stripLine();

  // Merge characters into text runs and nest sections.
  const root: MustacheToken[] = [];
  let tokens: MustacheToken[] = root;
  const stack: Array<{
    token: Extract<MustacheToken, { children: MustacheToken[] }>;
    parent: MustacheToken[];
  }> = [];
  let run = '';
  const flush = (): void => {
    if (run !== '') {
      tokens.push({ type: 'text', value: run });
      run = '';
    }
  };
  for (const r of raw) {
    if (r === null) continue;
    if (r.kind === 'char') {
      run += r.ch;
      continue;
    }
    flush();
    if (r.type === '#' || r.type === '^') {
      const token = {
        type: r.type,
        value: r.value,
        start: r.start,
        end: r.end,
        children: [],
      } as Extract<MustacheToken, { children: MustacheToken[] }>;
      tokens.push(token);
      stack.push({ token, parent: tokens });
      tokens = token.children;
    } else if (r.type === '/') {
      const top = stack.pop();
      if (!top) throw new TemplateError(`Unopened section "${r.value}"`, r.start);
      if (top.token.value !== r.value) {
        throw new TemplateError(`Unclosed section "${top.token.value}"`, top.token.start);
      }
      tokens = top.parent;
    } else {
      tokens.push({ type: r.type, value: r.value, start: r.start, end: r.end } as MustacheToken);
    }
  }
  flush();
  const unclosed = stack.pop();
  if (unclosed) {
    throw new TemplateError(`Unclosed section "${unclosed.token.value}"`, unclosed.token.start);
  }
  return root;
}

interface Frame {
  view: unknown;
  parent: Frame | null;
}

function hasProperty(obj: unknown, name: string): boolean {
  if (obj === null || obj === undefined) return false;
  if (typeof obj === 'object') return name in (obj as object);
  return Object.prototype.hasOwnProperty.call(Object(obj), name);
}

function lookup(frame: Frame, name: string): unknown {
  for (let c: Frame | null = frame; c !== null; c = c.parent) {
    let value: unknown;
    let hit = false;
    if (name === '.') {
      value = c.view;
      hit = true;
    } else if (name.includes('.')) {
      let inter: unknown = c.view;
      const names = name.split('.');
      let i = 0;
      while (inter !== null && inter !== undefined && i < names.length) {
        const key = names[i] as string;
        if (i === names.length - 1) hit = hasProperty(inter, key);
        inter = (Object(inter) as Record<string, unknown>)[key];
        i += 1;
      }
      value = inter;
    } else {
      value = (Object(c.view) as Record<string, unknown>)[name];
      hit = hasProperty(c.view, name);
    }
    if (hit) return value;
  }
  return undefined;
}

function renderTokens(tokens: MustacheToken[], frame: Frame): string {
  let out = '';
  for (const t of tokens) {
    switch (t.type) {
      case 'text':
        out += t.value;
        break;
      case 'name':
      case '&':
      case '{': {
        const v = lookup(frame, t.value);
        if (v !== null && v !== undefined) out += String(v);
        break;
      }
      case '#': {
        const v = lookup(frame, t.value);
        if (!v) break;
        if (Array.isArray(v)) {
          for (const item of v) out += renderTokens(t.children, { view: item, parent: frame });
        } else if (typeof v === 'object' || typeof v === 'string' || typeof v === 'number') {
          out += renderTokens(t.children, { view: v, parent: frame });
        } else {
          out += renderTokens(t.children, frame);
        }
        break;
      }
      case '^': {
        const v = lookup(frame, t.value);
        if (!v || (Array.isArray(v) && v.length === 0)) out += renderTokens(t.children, frame);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** Render `template` against `view` the way the server renders a prompt: no HTML escaping, no partials. */
export function renderTemplate(template: string, view: unknown): string {
  return renderTokens(parseTemplate(template), { view, parent: null });
}

/** One variable tag in a template. `inSection` tags are read against an inner value, which a form cannot know. */
export interface TagUse {
  name: string;
  start: number;
  end: number;
  inSection: boolean;
}

/** Every `{{name}}`, `{{{name}}}` and `{{&name}}` in the template. Section, comment and partial tags are not variables. */
export function variableTags(template: string): TagUse[] {
  const out: TagUse[] = [];
  const walk = (tokens: MustacheToken[], inSection: boolean): void => {
    for (const t of tokens) {
      if (t.type === 'name' || t.type === '&' || t.type === '{') {
        out.push({ name: t.value, start: t.start, end: t.end, inSection });
      } else if (t.type === '#' || t.type === '^') walk(t.children, true);
    }
  };
  walk(parseTemplate(template), false);
  return out;
}
