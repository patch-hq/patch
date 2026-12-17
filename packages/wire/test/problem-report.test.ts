import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  ISSUE_URL_MAX,
  issueBody,
  newIssueUrl,
  reportZip,
  versionsMarkdown,
  zipName,
} from '../src/problem-report.js';

describe('report a problem: the issue', () => {
  it('tables the versions and says where it was reported from', () => {
    const md = versionsMarkdown(
      [
        { label: 'Server', version: '1.1.10', nativeVersion: null },
        { label: 'Android phone', version: '1.1.10', nativeVersion: '1.1.7' },
        { label: 'Android phone 2', version: null, nativeVersion: null },
      ],
      { label: 'Desktop', os: 'macOS 26.3' },
    );
    expect(md).toBe(
      [
        '| Device | Patch |',
        '| --- | --- |',
        '| Server | 1.1.10 |',
        '| Android phone | 1.1.10 (app 1.1.7) |',
        '| Android phone 2 | not connected |',
        '',
        'Reported from: Desktop, macOS 26.3',
      ].join('\n'),
    );
  });

  it('puts the description first, then versions and logs only when chosen', () => {
    expect(issueBody({ description: ' It broke. ', versions: null, logs: null })).toBe('It broke.');
    const body = issueBody({
      description: 'It broke.',
      versions: '| v |',
      logs: { files: ['desktop.log', 'host.log'], zip: 'patch-report-2026-12-17.zip', hours: 2 },
    });
    expect(body).toContain('### Versions\n\n| v |');
    expect(body).toContain(
      '### Logs\n\npatch-report-2026-12-17.zip, the last 2 hours, scrubbed: desktop.log, host.log',
    );
    expect(body).toContain('<!-- Drag patch-report-2026-12-17.zip into this box');
    expect(
      issueBody({ description: 'x', versions: null, logs: { files: [], zip: 'z', hours: 1 } }),
    ).toBe('x');
  });

  it('links to a new issue on the repo, and leaves a long body to the clipboard', () => {
    const short = newIssueUrl('patch-hq/patch', 'Call drops', 'Body & more');
    expect(short.inLink).toBe(true);
    const u = new URL(short.url);
    expect(u.origin + u.pathname).toBe('https://github.com/patch-hq/patch/issues/new');
    expect(u.searchParams.get('title')).toBe('Call drops');
    expect(u.searchParams.get('body')).toBe('Body & more');

    const long = newIssueUrl('patch-hq/patch', 'Call drops', 'x'.repeat(ISSUE_URL_MAX));
    expect(long.inLink).toBe(false);
    expect(long.url.length).toBeLessThan(ISSUE_URL_MAX);
    expect(new URL(long.url).searchParams.get('body')).toContain('clipboard');
  });

  it('zips one file per log', () => {
    const zip = reportZip([
      { file: 'desktop.log', content: '{"t":1}\n' },
      { file: 'host.log', content: '{"time":2}\n' },
    ]);
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(['desktop.log', 'host.log']);
    expect(strFromU8(files['host.log']!)).toBe('{"time":2}\n');
    expect(zipName(new Date('2026-12-17T10:00:00Z'))).toBe('patch-report-2026-12-17.zip');
  });
});
