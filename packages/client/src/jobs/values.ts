// The values a prompt can use. A job's prompt (and a queue's "for each") is a
// mustache template rendered against what the fire carries: `{{now}}`,
// `{{payload.…}}` and `{{headers.…}}` from a webhook's request, and
// `{{gate.stdout}}` / `{{gate.verdict}}` from the job's check. This file lists
// them for the "Insert value" menu with live samples, finds names the job does
// not have (with the nearest one it does), and renders a preview with the
// samples filled in.

import {
  scriptVerdictLine,
  type JobGate,
  type JobTrigger,
  type WebhookLast,
} from '@patch/wire/jobs';
import { renderTemplate, TemplateError, variableTags } from './mustache.js';
import { wallOf } from './time.js';

/** One field of the last webhook request. */
export interface Candidate {
  /** The template the field stands for, braces and all. */
  key: string;
  /** The path, as the request shows it: `event_data.id`, `headers.x-event`. */
  label: string;
  value: string;
}

/** Every plain value in the last request: body fields by path, then headers. */
export function candidates(last: WebhookLast | undefined): Candidate[] {
  const req = last?.received ?? last?.rejected;
  if (!req) return [];
  const out: Candidate[] = [];
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v) || (typeof v === 'object' && v !== null)) {
      for (const [k, child] of Object.entries(v)) walk(child, path === '' ? k : `${path}.${k}`);
    } else if (path !== '' && v !== null && v !== undefined) {
      out.push({ key: `{{payload.${path}}}`, label: path, value: String(v) });
    }
  };
  try {
    walk(JSON.parse(req.body), '');
  } catch {
    // A body that is not JSON has no fields to offer.
  }
  for (const [k, v] of Object.entries(req.headers)) {
    out.push({ key: `{{headers.${k}}}`, label: `headers.${k}`, value: v });
  }
  return out;
}

/** What a key reads as on its chip: the field for a plain `{{path}}`, the template text otherwise. */
export function keyText(key: string): string {
  const m = /^\{\{\s*(?:payload\.)?([\w.-]+)\s*\}\}$/.exec(key);
  return m ? (m[1] as string) : key;
}

// ------------------------------------------------------------ what a job has

export interface ValueContext {
  trigger: JobTrigger;
  gate: JobGate | null;
  /** The last request a webhook job's address received, when it has had one. */
  last?: WebhookLast;
  /** What the check printed the last time it was tested. */
  test?: { stdout: string };
  /** Epoch ms; defaults to now. */
  now?: number;
  /** The zone the "Last request" heading's time is shown in. */
  zone?: string;
}

export interface ValueItem {
  /** "Everything it printed", "content". */
  label: string;
  /** A live sample, or null when there is none yet. Long values are cut to one line. */
  sample: string | null;
  /** `{{gate.stdout}}` */
  template: string;
  /** The name inside the braces, `gate.stdout`. */
  name: string;
}

export interface ValueGroup {
  /** "Check", "Last request, 12:48", "Time". */
  title: string;
  items: ValueItem[];
}

const oneLine = (s: string, max = 60): string => {
  const flat = s.trim().replace(/\s*\n\s*/g, ' ');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The names of the fields of a request, last segment first: `content` for `event_data.content`, unless two share it. */
function shortLabels(items: Candidate[]): string[] {
  const last = (p: string): string => p.split('.').pop() as string;
  return items.map((c) =>
    c.label.startsWith('headers.') ||
    items.filter((o) => last(o.label) === last(c.label)).length > 1
      ? c.label
      : last(c.label),
  );
}

const nameOf = (template: string): string => template.replace(/^\{\{|\}\}$/g, '');

/** The values the "Insert value" menu offers, grouped. */
export function insertValues(ctx: ValueContext): ValueGroup[] {
  const groups: ValueGroup[] = [];
  const now = ctx.now ?? Date.now();
  if (ctx.gate !== null) {
    const stdout = ctx.test ? ctx.test.stdout.trim() : null;
    groups.push({
      title: 'Check',
      items: [
        {
          label: 'Everything it printed',
          sample: stdout === null ? null : oneLine(stdout),
          template: '{{gate.stdout}}',
          name: 'gate.stdout',
        },
        {
          label: 'Last line it printed',
          sample: stdout === null ? null : oneLine(scriptVerdictLine(stdout) ?? ''),
          template: '{{gate.verdict}}',
          name: 'gate.verdict',
        },
      ],
    });
  }
  if (ctx.trigger.type === 'webhook') {
    const found = candidates(ctx.last);
    const req = ctx.last?.received ?? ctx.last?.rejected;
    const labels = shortLabels(found);
    const at = req ? wallOf(req.at, ctx.zone && ctx.zone !== '' ? ctx.zone : 'UTC').time : null;
    groups.push({
      title: at === null ? 'Last request' : `Last request, ${at}`,
      items: found.map((c, i) => ({
        label: labels[i] as string,
        sample: oneLine(c.value),
        template: c.key,
        name: nameOf(c.key),
      })),
    });
  }
  groups.push({
    title: 'Time',
    items: [
      {
        label: 'When it ran',
        sample: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        template: '{{now}}',
        name: 'now',
      },
    ],
  });
  return groups;
}

// ------------------------------------------------------------ inserting

export interface TextEdit {
  text: string;
  /** Where the cursor goes: just after what was inserted. */
  cursor: number;
}

/**
 * Put a value into the prompt at the cursor (replacing the selection). With
 * `skipIfEmpty` the line it lands on is wrapped so that, when the value is empty,
 * the whole line disappears: the section tags sit on lines of their own, which
 * mustache drops with the newline.
 */
export function insertValue(
  text: string,
  selection: { start: number; end: number },
  item: Pick<ValueItem, 'template' | 'name'>,
  skipIfEmpty: boolean,
): TextEdit {
  const { start, end } = selection;
  if (!skipIfEmpty) {
    return {
      text: text.slice(0, start) + item.template + text.slice(end),
      cursor: start + item.template.length,
    };
  }
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', end);
  const lineEnd = nl === -1 ? text.length : nl;
  const line = text.slice(lineStart, start) + item.template + text.slice(end, lineEnd);
  const open = `{{#${item.name}}}\n`;
  const wrapped = `${open}${line}\n{{/${item.name}}}`;
  return {
    text: text.slice(0, lineStart) + wrapped + text.slice(lineEnd),
    cursor: lineStart + open.length + (start - lineStart) + item.template.length,
  };
}

// ------------------------------------------------------------ unknown names

export interface UnknownName {
  /** As written, `gate.output`. */
  name: string;
  /** Where the tag sits in the prompt, braces included. */
  start: number;
  end: number;
  /** The nearest name the job has, when one is near. */
  suggestion: string | null;
  /** "{{gate.output}} is not a value this job has. Did you mean {{gate.stdout}}?" */
  message: string;
}

/** Can `name` be read from what a fire of this job carries? Payload and header fields are open ended, so any path under them counts. */
export function isKnownName(name: string, ctx: ValueContext): boolean {
  if (name === '.' || name === 'now') return true;
  if (name === 'payload' || name.startsWith('payload.')) return true;
  if (ctx.trigger.type === 'webhook') {
    if (name === 'headers' || name.startsWith('headers.')) return true;
    if (name === 'webhook' || name.startsWith('webhook.')) return true;
  }
  if (ctx.gate !== null && (name === 'gate.stdout' || name === 'gate.verdict' || name === 'gate')) {
    return true;
  }
  return false;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = row[j] as number;
      row[j] = Math.min(
        (row[j] as number) + 1,
        (row[j - 1] as number) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return row[b.length] as number;
}

/** The name the job has that `name` is nearest to, or null when none is near enough to be a guess worth showing. */
export function nearestName(name: string, ctx: ValueContext): string | null {
  const have = ['now', 'payload', ...(ctx.gate ? ['gate.stdout', 'gate.verdict'] : [])];
  if (ctx.trigger.type === 'webhook') {
    have.push(...candidates(ctx.last).map((c) => nameOf(c.key)));
  }
  let best: string | null = null;
  let bestD = Infinity;
  for (const h of have) {
    const d = distance(name.toLowerCase(), h.toLowerCase());
    if (d < bestD) {
      best = h;
      bestD = d;
    }
  }
  // Near means half the longer name or less: gate.output → gate.stdout, not now.
  return best !== null && bestD <= Math.max(2, Math.floor(Math.max(name.length, best.length) / 2))
    ? best
    : null;
}

/**
 * The `{{names}}` in a template that this job does not have. Sections
 * (`{{#x}}`, `{{^x}}`) are never reported, and neither is anything inside one:
 * there `{{name}}` is read against what the section selected.
 */
export function unknownNames(template: string, ctx: ValueContext): UnknownName[] {
  let tags;
  try {
    tags = variableTags(template);
  } catch (err) {
    if (err instanceof TemplateError) return [];
    throw err;
  }
  return tags
    .filter((t) => !t.inSection && !isKnownName(t.name, ctx))
    .map((t) => {
      const suggestion = nearestName(t.name, ctx);
      const message =
        `{{${t.name}}} is not a value this job has.` +
        (suggestion ? ` Did you mean {{${suggestion}}}?` : '');
      return { name: t.name, start: t.start, end: t.end, suggestion, message };
    });
}

/** Does the template parse? A prompt with an unclosed section is a problem the person must see. */
export function templateProblem(template: string): string | null {
  try {
    variableTags(template);
    return null;
  } catch (err) {
    if (err instanceof TemplateError) return err.message;
    throw err;
  }
}

// ------------------------------------------------------------ preview

/** The view a prompt is previewed against: the last request, the last test, and the time. */
export function sampleView(ctx: ValueContext): Record<string, unknown> {
  const view: Record<string, unknown> = {
    now: new Date(ctx.now ?? Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
  const req = ctx.last?.received ?? ctx.last?.rejected;
  if (ctx.trigger.type === 'webhook' && req) {
    try {
      view.payload = JSON.parse(req.body);
    } catch {
      view.payload = req.body;
    }
    view.headers = req.headers;
  }
  if (ctx.gate !== null && ctx.test) {
    const stdout = ctx.test.stdout.trim();
    view.gate = { stdout, verdict: scriptVerdictLine(stdout) ?? '' };
  }
  return view;
}

/** The prompt with the values filled in: same rules as the server, no escaping. Null when the template does not parse (`templateProblem` says why). */
export function previewPrompt(template: string, ctx: ValueContext): string | null {
  try {
    return renderTemplate(template, sampleView(ctx));
  } catch (err) {
    if (err instanceof TemplateError) return null;
    throw err;
  }
}

/** A piece of the preview: text from the prompt itself, or a value filled in. */
export interface PreviewPart {
  text: string;
  filled: boolean;
}

const OPEN = '\u0001';
const CLOSE = '\u0002';

/** Mark every non-empty value in the view, so the rendered text says which of it was filled in. Truthiness is unchanged. */
function marked(v: unknown): unknown {
  if (typeof v === 'string') return v === '' ? v : `${OPEN}${v}${CLOSE}`;
  if (typeof v === 'number') return v !== 0 && Number.isFinite(v) ? `${OPEN}${v}${CLOSE}` : v;
  if (Array.isArray(v)) return v.map(marked);
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, marked(x)]));
  }
  return v;
}

/** `previewPrompt`, split into the prompt's own text and the values filled into it, in order. Null when the template does not parse. */
export function previewParts(template: string, ctx: ValueContext): PreviewPart[] | null {
  let text: string;
  try {
    text = renderTemplate(template, marked(sampleView(ctx)));
  } catch (err) {
    if (err instanceof TemplateError) return null;
    throw err;
  }
  const parts: PreviewPart[] = [];
  let filled = false;
  let at = '';
  const flush = (): void => {
    if (at !== '') parts.push({ text: at, filled });
    at = '';
  };
  for (const ch of text) {
    if (ch === OPEN || ch === CLOSE) {
      flush();
      filled = ch === OPEN;
    } else at += ch;
  }
  flush();
  return parts;
}
