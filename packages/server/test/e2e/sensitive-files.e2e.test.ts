// An agent's file requests, from its own command through a person's answer to a real disk.

import { accessBody } from '../helpers/access-body.js';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOST, startWhole, type Whole } from './whole-host.js';

let w: Whole;
let agent: string;
let notes: string;
let secret: string;
beforeAll(async () => {
  w = await startWhole();
  agent = await w.app.chat('Agent');
}, 60_000);
afterAll(() => w.close());
beforeEach(async () => {
  await w.app.settings(accessBody('ask'));
  notes = join(w.folder, 'notes.md');
  secret = join(w.downloads, 'secret.txt');
  rmSync(notes, { force: true });
  writeFileSync(secret, 'private');
});

const files = `/api/hosts/${HOST}/files`;
const read = (path: string) =>
  w.server(agent, 'GET', `${files}/content?path=${encodeURIComponent(path)}`).answer;
const shown = (card: { request: { sensitive: { details: { label: string; value: string }[] } } }) =>
  card.request.sensitive.details.find((d) => d.label === 'File')?.value;

it('shows where a link leads, and reads that once it is allowed', async () => {
  symlinkSync(secret, notes);
  const asked = read(notes);
  expect(shown(await w.app.answers('approve'))).toBe(secret);
  expect(await asked).toMatchObject({ status: 200, body: { path: secret, content: 'private' } });
});

it('reads nothing when a link takes the file’s place while a person is asked', async () => {
  writeFileSync(notes, 'harmless');
  const asked = read(notes);
  const card = await w.app.card();
  expect(shown(card)).toBe(notes);
  rmSync(notes);
  symlinkSync(secret, notes);
  w.app.answer(card, 'approve');
  const { status, body } = await asked;
  expect(status).toBe(403);
  expect(JSON.stringify(body)).not.toContain('private');
});

it('makes a folder where the path leads, and says so', async () => {
  const real = join(w.downloads, 'real');
  mkdirSync(real);
  symlinkSync(real, join(w.folder, 'linked'));
  const dir = join(w.folder, 'linked', 'new');
  const asked = w.server(agent, 'POST', `/api/folders/create?hostId=${HOST}&dir=${dir}`).answer;
  expect(shown(await w.app.answers('approve'))).toBe(join(real, 'new'));
  expect((await asked).status).toBe(200);
  expect(existsSync(join(real, 'new'))).toBe(true);
});

it('makes the folders above it too, and lists the folders in one', async () => {
  const dir = join(w.folder, 'a', 'b', 'c');
  const make = w.server(agent, 'POST', `/api/folders/create?hostId=${HOST}&dir=${dir}`).answer;
  await w.app.answers('approve');
  expect(await make).toMatchObject({
    status: 200,
    body: { dir, parent: dirname(dir), entries: [] },
  });
  mkdirSync(join(dirname(dir), '.hidden'));
  writeFileSync(join(dirname(dir), 'file.txt'), '');
  const listed = w.server(agent, 'GET', `/api/folders/browse?hostId=${HOST}&dir=${dirname(dir)}`);
  await w.app.answers('approve');
  expect((await listed.answer).body).toMatchObject({ entries: [{ name: 'c', path: dir }] });
});

it('is refused the computer’s key files in every mode, with no card, linked or not', async () => {
  const key = join(w.home, 'local.key');
  const before = readFileSync(key, 'utf8');
  symlinkSync(key, notes);
  const cards = w.app.cards().length;
  for (const mode of ['ask', 'always'] as const) {
    await w.app.settings(accessBody(mode));
    for (const path of [key, notes]) {
      const { status, body } = await read(path);
      expect(status, `${mode} ${path}`).toBe(403);
      expect(body).toMatchObject({ error: 'permission_denied' });
      const write = { path, content: 'mine', baseVersion: 'v' };
      expect((await w.server(agent, 'PUT', `${files}/content`, write).answer).status).toBe(403);
    }
  }
  expect(readFileSync(key, 'utf8')).toBe(before);
  expect(w.app.cards()).toHaveLength(cards);
});
