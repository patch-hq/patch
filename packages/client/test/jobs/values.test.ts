import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  candidates,
  insertValue,
  insertValues,
  keyText,
  nearestName,
  previewParts,
  previewPrompt,
  renderTemplate,
  runWords,
  templateProblem,
  unknownNames,
  variableTags,
  gateTestView,
  type ValueContext,
} from '../../src/index.js';

const last = {
  received: {
    at: Date.UTC(2026, 11, 28, 12, 48),
    method: 'POST',
    headers: { 'x-event': 'item:added' },
    body: JSON.stringify({
      event_name: 'item:added',
      event_data: { id: '6X7r', content: 'Book the boiler service', priority: 4 },
      nothing: null,
    }),
  },
};
const webhook: ValueContext = {
  trigger: { type: 'webhook', address: 'a' },
  gate: null,
  last,
  now: Date.UTC(2026, 11, 28, 13, 5),
  zone: 'UTC',
};
const checked: ValueContext = {
  trigger: { type: 'cron', expression: '*/5 * * * *' },
  gate: { hostId: 'h', folder: '/f', command: 'x' },
  test: { stdout: './beach.jpg\n./dog.jpg\n' },
  now: Date.UTC(2026, 11, 28, 13, 5),
};

describe('mustache, against the server’s own library', () => {
  const server = fileURLToPath(new URL('../../../server/package.json', import.meta.url));
  let Mustache: {
    render(t: string, v: unknown, p: object, o: { escape(s: string): string }): string;
  } | null = null;
  Mustache = createRequire(server)('mustache');
  const view = {
    now: '2026-12-28T13:05:00Z',
    payload: {
      title: 'A & B <c>',
      list: [{ n: 1 }, { n: 2 }, { n: 0 }],
      empty: [],
      zero: 0,
      no: false,
      s: '',
      obj: { a: { b: 'deep' } },
      items: ['x', 'y'],
    },
    gate: { stdout: 'one\ntwo', verdict: 'two' },
  };
  const templates = [
    'plain text',
    '{{now}}',
    '{{{payload.title}}} {{&payload.title}} {{payload.title}}',
    '{{payload.obj.a.b}} {{payload.missing.deeper}} {{payload.zero}} {{payload.no}}',
    '{{#payload.list}}[{{n}}]{{/payload.list}}',
    '{{#payload.list}}{{n}}{{^n}}none{{/n}},{{/payload.list}}',
    '{{#payload.items}}{{.}};{{/payload.items}}',
    '{{^payload.empty}}nothing{{/payload.empty}}',
    '{{^payload.list}}nothing{{/payload.list}}',
    '{{#payload}}{{title}}|{{#obj}}{{#a}}{{b}}{{/a}}{{/obj}}{{/payload}}',
    '{{#payload}}\n- {{title}}\n{{/payload}}\nafter',
    'before\n  {{#payload.obj}}  \n  inner\n  {{/payload.obj}}  \nafter',
    '{{#gate.stdout}}\nOutput: {{gate.stdout}}\n{{/gate.stdout}}\ntail',
    '{{#payload.s}}\nnever\n{{/payload.s}}\nkept',
    'a {{! a comment }} b',
    '{{ now }} {{  payload.title  }}',
    '{{=<% %>=}}<% now %> {{now}}',
    '{{> missing}}x',
    '{{#payload.zero}}zero{{/payload.zero}}{{^payload.zero}}is zero{{/payload.zero}}',
    '{{#payload.title}}{{.}}{{/payload.title}}',
    '{{payload}}',
    '{{payload.items}}',
  ];
  it.each(templates)('renders %j as the server does', (template) => {
    const expected = Mustache!.render(template, view, {}, { escape: (s) => s });
    expect(renderTemplate(template, view)).toBe(expected);
  });
  it('reads the same errors', () => {
    expect(() => renderTemplate('{{#a}}', {})).toThrow(/Unclosed section/);
    expect(() => renderTemplate('{{/a}}', {})).toThrow(/Unopened section/);
    expect(() => renderTemplate('{{#a}}{{/b}}', {})).toThrow(/Unclosed section "a"/);
    expect(() => renderTemplate('{{a', {})).toThrow(/Unclosed tag/);
    expect(templateProblem('{{#a}}')).toMatch(/Unclosed/);
    expect(templateProblem('{{a}}')).toBeNull();
  });
});

describe('the last request', () => {
  it('lists body fields by path, then headers, and skips nulls', () => {
    expect(candidates(last).map((c) => c.key)).toEqual([
      '{{payload.event_name}}',
      '{{payload.event_data.id}}',
      '{{payload.event_data.content}}',
      '{{payload.event_data.priority}}',
      '{{headers.x-event}}',
    ]);
    expect(candidates(undefined)).toEqual([]);
  });
  it('a body that is not JSON offers only headers', () => {
    const odd = { received: { ...last.received, body: 'plain text' } };
    expect(candidates(odd).map((c) => c.label)).toEqual(['headers.x-event']);
  });
  it('a plain key reads as its field and any other as its text', () => {
    expect(keyText('{{payload.event_data.id}}')).toBe('event_data.id');
    expect(keyText('{{payload.a}}{{^payload.a}}{{payload.b}}{{/payload.a}}')).toContain('{{^');
  });
});

describe('Insert value', () => {
  it('for a check: what it printed, its last line, and the time, with live samples from the last test', () => {
    const groups = insertValues(checked);
    expect(groups.map((g) => g.title)).toEqual(['Check', 'Time']);
    expect(groups[0]!.items).toEqual([
      {
        label: 'Everything it printed',
        sample: './beach.jpg ./dog.jpg',
        template: '{{gate.stdout}}',
        name: 'gate.stdout',
      },
      {
        label: 'Last line it printed',
        sample: './dog.jpg',
        template: '{{gate.verdict}}',
        name: 'gate.verdict',
      },
    ]);
    expect(groups[1]!.items[0]).toMatchObject({
      template: '{{now}}',
      sample: '2026-12-28T13:05:00Z',
    });
  });
  it('before the check has been tested the samples are empty, not made up', () => {
    const { test: _t, ...untested } = checked;
    expect(insertValues(untested)[0]!.items.map((i) => i.sample)).toEqual([null, null]);
  });
  it('for a webhook: the fields of the last request with the time it came, then the time', () => {
    const groups = insertValues(webhook);
    expect(groups.map((g) => g.title)).toEqual(['Last request, 12:48', 'Time']);
    expect(groups[0]!.items.map((i) => [i.label, i.sample, i.template])).toEqual([
      ['event_name', 'item:added', '{{payload.event_name}}'],
      ['id', '6X7r', '{{payload.event_data.id}}'],
      ['content', 'Book the boiler service', '{{payload.event_data.content}}'],
      ['priority', '4', '{{payload.event_data.priority}}'],
      ['headers.x-event', 'item:added', '{{headers.x-event}}'],
    ]);
  });
  it('a webhook that has had no request offers just the time and says so in the heading', () => {
    const groups = insertValues({ ...webhook, last: undefined });
    expect(groups[0]!.title).toBe('Last request');
    expect(groups[0]!.items).toEqual([]);
  });
  it('a schedule with no check offers only the time', () => {
    expect(
      insertValues({ trigger: { type: 'cron', expression: '* * * * *' }, gate: null }).map(
        (g) => g.title,
      ),
    ).toEqual(['Time']);
  });
  it('two fields called the same are told apart by their path', () => {
    const twin = {
      received: { ...last.received, body: JSON.stringify({ a: { id: 1 }, b: { id: 2 } }) },
    };
    expect(
      insertValues({ ...webhook, last: twin })[0]!
        .items.map((i) => i.label)
        .slice(0, 2),
    ).toEqual(['a.id', 'b.id']);
  });
});

describe('inserting a value', () => {
  const item = { template: '{{payload.p}}', name: 'payload.p' };
  it('puts it at the cursor and moves the cursor past it', () => {
    expect(insertValue('Do this: ', { start: 9, end: 9 }, item, false)).toEqual({
      text: 'Do this: {{payload.p}}',
      cursor: 22,
    });
  });
  it('replaces a selection', () => {
    expect(insertValue('a XXX b', { start: 2, end: 5 }, item, false).text).toBe(
      'a {{payload.p}} b',
    );
  });
  it('wraps its line in a section on lines of their own, so an empty value drops the line', () => {
    const edit = insertValue('first\nPriority: \nlast', { start: 16, end: 16 }, item, true);
    expect(edit.text).toBe('first\n{{#payload.p}}\nPriority: {{payload.p}}\n{{/payload.p}}\nlast');
    expect(edit.text.slice(0, edit.cursor).endsWith('Priority: {{payload.p}}')).toBe(true);
    expect(renderTemplate(edit.text, { payload: { p: '' } })).toBe('first\nlast');
    expect(renderTemplate(edit.text, { payload: { p: 'high' } })).toBe(
      'first\nPriority: high\nlast',
    );
  });
  it('wraps the last line and the first line', () => {
    expect(
      renderTemplate(insertValue('x: ', { start: 3, end: 3 }, item, true).text, {
        payload: { p: '' },
      }),
    ).toBe('');
    const first = insertValue('x: \nrest', { start: 3, end: 3 }, item, true);
    expect(renderTemplate(first.text, { payload: { p: '' } })).toBe('rest');
  });
});

describe('unknown names', () => {
  it('names the value and the nearest one the job has', () => {
    const found = unknownNames('Say what is new:\n\n{{gate.output}}', checked);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'gate.output', suggestion: 'gate.stdout' });
    expect(found[0]!.message).toBe(
      '{{gate.output}} is not a value this job has. Did you mean {{gate.stdout}}?',
    );
  });
  it('a check value on a job with no check is unknown, and has no near suggestion', () => {
    const found = unknownNames('{{gate.stdout}}', {
      trigger: { type: 'cron', expression: '* * * * *' },
      gate: null,
    });
    expect(found).toHaveLength(1);
    expect(found[0]!.suggestion).toBeNull();
  });
  it('knows now, payload fields and headers of a webhook, and the check values', () => {
    expect(
      unknownNames(
        '{{now}} {{payload.a.b.c}} {{headers.x-y}} {{payload}} {{{payload.x}}}',
        webhook,
      ),
    ).toEqual([]);
    expect(unknownNames('{{gate.stdout}} {{gate.verdict}} {{now}}', checked)).toEqual([]);
  });
  it('headers on a schedule are unknown', () => {
    const cron = { trigger: { type: 'cron', expression: '* * * * *' } as const, gate: null };
    expect(unknownNames('{{headers.x}}', cron)).toHaveLength(1);
  });
  it('never reports a section, and nothing inside one', () => {
    const text =
      'Tasks:\n{{#payload}}\n- {{content}}\n{{^content}}untitled{{/content}}\n{{/payload}}\n{{#nope}}{{inner}}{{/nope}}{{^alsoNope}}x{{/alsoNope}}';
    expect(unknownNames(text, webhook)).toEqual([]);
    expect(variableTags(text).filter((t) => !t.inSection)).toEqual([]);
  });
  it('a typo of a webhook field suggests the real one from the last request', () => {
    expect(nearestName('payload.event_data.contnt', webhook)).toBe('payload.event_data.content');
  });
  it('a template that does not parse reports nothing here and a problem there', () => {
    expect(unknownNames('{{#a}}', checked)).toEqual([]);
    expect(templateProblem('{{#a}}')).not.toBeNull();
  });
  it('says where the tag is, braces included', () => {
    const [u] = unknownNames('x {{gate.output}} y', checked);
    expect('x {{gate.output}} y'.slice(u!.start, u!.end)).toBe('{{gate.output}}');
  });
});

describe('preview', () => {
  it('fills in the check’s output, without HTML escaping', () => {
    const { test: _t, ...rest } = checked;
    void rest;
    expect(previewPrompt('Say what is new in these photos:\n\n{{gate.stdout}}', checked)).toBe(
      'Say what is new in these photos:\n\n./beach.jpg\n./dog.jpg',
    );
    expect(
      previewPrompt('{{payload.t}}', {
        ...webhook,
        last: { received: { ...last.received, body: '{"t":"A & B <i>"}' } },
      }),
    ).toBe('A & B <i>');
  });
  it('fills a webhook prompt from the last request and drops an empty section’s line', () => {
    const text =
      'Do this task:\n\n{{payload.event_data.content}}\n{{#payload.event_data.nope}}\nNote: {{payload.event_data.nope}}\n{{/payload.event_data.nope}}';
    expect(previewPrompt(text, webhook)).toBe('Do this task:\n\nBook the boiler service\n');
  });
  it('the real-world section prompt renders as the server would', () => {
    const text = '{{#payload}}\nTitle: {{event_name}}\n{{/payload}}';
    expect(previewPrompt(text, webhook)).toBe('Title: item:added\n');
  });
  it('is null when the template cannot be read', () => {
    expect(previewPrompt('{{#a}}', webhook)).toBeNull();
  });
  it('values with no sample yet are empty', () => {
    expect(previewPrompt('[{{gate.stdout}}]', { ...checked, test: undefined })).toBe('[]');
  });
  it('previewParts says which text was filled in, and reads as previewPrompt does', () => {
    const text = 'Say what is new:\n\n{{gate.stdout}}\n{{#payload.nope}}x{{/payload.nope}}';
    const parts = previewParts(text, checked)!;
    expect(parts.map((p) => p.text).join('')).toBe(previewPrompt(text, checked));
    expect(parts.filter((p) => p.filled).map((p) => p.text)).toEqual(['./beach.jpg\n./dog.jpg']);
    expect(previewParts('{{#a}}', webhook)).toBeNull();
    expect(previewParts('[{{gate.stdout}}]', { ...checked, test: undefined })).toEqual([
      { text: '[]', filled: false },
    ]);
  });
});

describe('words for a run and a test', () => {
  it('a held fire is Skipped and a broken check is Check broke, each with its reason', () => {
    expect(runWords({ status: 'gate-held', action: { output: 'Nothing new\n' } })).toEqual({
      label: 'Skipped',
      reason: 'Nothing new',
      line: 'Skipped: Nothing new',
    });
    expect(runWords({ status: 'gate-error', error: 'Exited 1 without printing why.' })).toEqual({
      label: 'Check broke',
      reason: 'Exited 1 without printing why.',
      line: 'Check broke',
    });
    expect(runWords({ status: 'gate-held' }).line).toBe('Skipped');
    expect(runWords({ status: 'ok' }).label).toBe('Succeeded');
  });
  it('a test result reads the way the design says', () => {
    expect(gateTestView({ result: 'run', exitCode: 0, stdout: './a.jpg\n./b.jpg\n' })).toEqual({
      state: 'run',
      title: 'Would run',
      text: './a.jpg  ./b.jpg',
    });
    expect(
      gateTestView({ result: 'skip', exitCode: 1, stdout: 'Nothing new\n', reason: 'Nothing new' }),
    ).toEqual({
      state: 'skip',
      title: 'Would skip',
      text: 'Nothing new',
    });
    expect(
      gateTestView({
        result: 'broken',
        exitCode: 1,
        stdout: '',
        reason: 'Exited 1 without printing why. Print a reason to skip the run.',
      }),
    ).toMatchObject({ state: 'broken', title: 'Check broke' });
  });
});
