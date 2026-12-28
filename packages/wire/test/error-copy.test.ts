// The error-copy module owns every user-facing error title (spec/14 § Toasts).
// These tests hold the code table that turns a host's machine-readable failure into one.

import { describe, it, expect } from 'vitest';
import { errorCopy, errorDetailLine, isFailedVerb } from '../src/error-copy.js';

const HOST_PARAGRAPH =
  'host dev-daemon-1 has never read a model catalogue, so it has no last-used model; ' +
  'name a model on the spawn or connect the backend credential on that host';

describe('failed', () => {
  it('says "<Verb> failed" with no raw message in it', () => {
    expect(errorCopy.failed('archive').text).toBe('Archive failed');
    expect(errorCopy.failed('mark done').text).toBe('Mark done failed');
  });

  it('knows its verbs', () => {
    expect(isFailedVerb('archive')).toBe(true);
    expect(isFailedVerb('Could not archive: ENOENT')).toBe(false);
  });
});

describe('fromCode', () => {
  it('never puts an unrecognised code in the title, but keeps it as detail', () => {
    const models = errorCopy.fromCode({ code: 'upstream' }, 'models');
    expect(models.title.text).toBe('Couldn’t load models');
    expect(models.detail).toBe('upstream');
    const spawn = errorCopy.fromCode({ code: 'wibble_wobble_9000' }, 'spawn');
    expect(spawn.title.text).toBe('Couldn’t start chat');
    expect(spawn.detail).toBe('wibble_wobble_9000');
    expect(errorCopy.fromCode({ code: 'x' }, 'host').title.text).toBe('Host refused');
  });

  it('replaces a daemon-authored paragraph rather than passing it through', () => {
    const out = errorCopy.fromCode(
      { code: 'no_model_catalogue', message: HOST_PARAGRAPH },
      'spawn',
    );
    expect(out.title.text).toBe('Choose a model');
    expect(out.detail).toContain('no_model_catalogue');
    expect(out.detail).toContain(HOST_PARAGRAPH);
  });

  it('reads an offline or silent host as a sentence at the models site', () => {
    expect(errorCopy.fromCode({ code: 'host_offline' }, 'models').title.text).toBe('Host offline');
    expect(errorCopy.fromCode({ code: 'daemon_timeout' }, 'models').title.text).toBe(
      'Host not answering',
    );
  });

  it('offers Settings as the next step for a sign-in failure only', () => {
    expect(errorCopy.fromCode({ code: 'oauth_unavailable' }, 'models').step).toBe('settings');
    expect(errorCopy.fromCode({ code: 'daemon_timeout' }, 'models').step).toBeNull();
  });

  it('finds a code embedded in a longer message and keeps the message as detail', () => {
    const out = errorCopy.fromCode(
      { message: 'GET /api/models failed: oauth_unavailable on d1' },
      'models',
    );
    expect(out.title.text).toBe('Not signed in');
    expect(out.detail).toBe('GET /api/models failed: oauth_unavailable on d1');
  });

  it('has an empty detail when there was nothing to keep, and does not repeat a code that is the message', () => {
    expect(errorCopy.fromCode({}, 'models').detail).toBe('');
    expect(
      errorCopy.fromCode({ code: 'folder_not_found', message: 'folder_not_found' }, 'spawn').detail,
    ).toBe('folder_not_found');
  });
});

describe('errorDetailLine', () => {
  it('puts the detail on one line, and says nothing when there is none', () => {
    expect(errorDetailLine('a\n  b\tc')).toBe('a b c');
    expect(errorDetailLine('   ')).toBeNull();
    expect(errorDetailLine(undefined)).toBeNull();
  });
});
